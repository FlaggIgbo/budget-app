import crypto = require('crypto');
import amqp = require('amqplib');
import envConfigModule = require('../../config/env.config');
const { getEnvConfig } = envConfigModule;
import posthogErrors = require('../infrastructure/posthog-errors.service');

// ============================================================================
// RABBITMQ DOMAIN EVENT BUS
// Publishes and subscribes to domain events over a durable RabbitMQ topic
// exchange (`budget_app.events`). Services emit domain facts without knowing
// which downstream consumers react to them.
// ============================================================================

const EVENTS_EXCHANGE = 'budget_app.events';

const DomainEvents = {
  USER_LOGGED_IN: 'user.logged_in',
  PLAID_SYNC_UPDATES_AVAILABLE: 'plaid.webhook.sync_updates_available',
  PLAID_ITEM_ERROR: 'plaid.webhook.item_error',
  BANK_ENROLLMENT_CREATED: 'bank.enrollment.created',
  BANK_SYNC_REQUESTED: 'bank.sync.requested',
  BANK_SYNC_COMPLETED: 'bank.sync.completed',
  BANK_CHECKING_DEPOSIT_DETECTED: 'bank.checking.deposit_detected',
  PUSH_NOTIFICATION_REQUESTED: 'push.notification.requested',
  RULE_BACKFILL_REQUESTED: 'rule.backfill.requested',
  RULE_BACKFILL_COMPLETED: 'rule.backfill.completed',
  BUDGET_THRESHOLD_CROSSED: 'budget.threshold_crossed',
} as const;

interface DomainEventEnvelope<T = Record<string, any>> {
  id: string;
  type: string;
  occurredAt: string;
  payload: T;
}

interface PublishEventOptions {
  id?: string;
  priority?: number;
  headers?: Record<string, any>;
}

interface SubscribeOptions {
  prefetch?: number;
  arguments?: Record<string, any>;
  manualAck?: boolean;
}

let connection: any = null;
let channel: any = null;
let connectingPromise: Promise<any> | null = null;
let customChannelFactory: (() => Promise<any>) | null = null;

// Match AMQP topic patterns: '*' matches one dot-segment, '#' matches zero or more
function matchesTopicPattern(pattern: string, routingKey: string): boolean {
  const patternParts = pattern.split('.');
  const keyParts = routingKey.split('.');

  const match = (pi: number, ki: number): boolean => {
    if (pi === patternParts.length && ki === keyParts.length) return true;
    if (pi === patternParts.length) return false;
    const token = patternParts[pi];
    if (token === '#') {
      for (let skip = ki; skip <= keyParts.length; skip++) {
        if (match(pi + 1, skip)) return true;
      }
      return false;
    }
    if (ki === keyParts.length) return false;
    if (token === '*' || token === keyParts[ki]) {
      return match(pi + 1, ki + 1);
    }
    return false;
  };

  return match(0, 0);
}

/** Lightweight in-memory AMQP topic channel used when RABBITMQ_URL=memory (e.g. Render Dev). */
function createInMemoryChannel() {
  const bindings = new Map<string, Set<string>>();
  const consumers = new Map<string, Array<(msg: any) => Promise<void> | void>>();
  let consumerSeq = 0;

  return {
    async assertExchange(_exchange: string, _type: string, _options?: Record<string, any>) {
      return { exchange: EVENTS_EXCHANGE };
    },
    async assertQueue(queueName: string, _options?: Record<string, any>) {
      if (!bindings.has(queueName)) {
        bindings.set(queueName, new Set());
      }
      return {
        queue: queueName,
        messageCount: 0,
        consumerCount: consumers.get(queueName)?.length || 0,
      };
    },
    async bindQueue(queueName: string, _exchange: string, routingKey: string) {
      if (!bindings.has(queueName)) {
        bindings.set(queueName, new Set());
      }
      bindings.get(queueName)!.add(routingKey);
    },
    async prefetch(_count: number) {},
    async consume(queueName: string, onMessage: (msg: any) => Promise<void> | void) {
      const list = consumers.get(queueName) || [];
      list.push(onMessage);
      consumers.set(queueName, list);
      return { consumerTag: `mem-consumer-${++consumerSeq}` };
    },
    publish(
      _exchange: string,
      routingKey: string,
      content: Buffer,
      properties: Record<string, any> = {}
    ) {
      for (const [queueName, keys] of bindings.entries()) {
        const matched = Array.from(keys).some((pattern) =>
          matchesTopicPattern(pattern, routingKey)
        );
        if (!matched) continue;
        const queueConsumers = consumers.get(queueName);
        if (!queueConsumers || queueConsumers.length === 0) continue;
        const msg = {
          content,
          fields: { routingKey, exchange: EVENTS_EXCHANGE },
          properties,
        };
        for (const handler of queueConsumers) {
          queueMicrotask(() => {
            Promise.resolve(handler(msg)).catch(() => {});
          });
        }
      }
      return true;
    },
    ack(_msg: any) {},
    nack(_msg: any, _allUpTo?: boolean, _requeue?: boolean) {},
    on(_event: string, _listener: (...args: any[]) => void) {},
    async close() {
      bindings.clear();
      consumers.clear();
    },
  };
}

// Allow tests to inject an AMQP-compatible channel factory
function setChannelFactory(factory: (() => Promise<any>) | null) {
  customChannelFactory = factory;
  connection = null;
  channel = null;
  connectingPromise = null;
}

async function getChannel(): Promise<any> {
  if (channel) {
    return channel;
  }

  // Reuse an in-flight connection attempt so parallel callers don't open duplicate sockets
  if (connectingPromise) {
    return await connectingPromise;
  }

  connectingPromise = (async () => {
    try {
      if (customChannelFactory) {
        const ch = await customChannelFactory();
        await ch.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
        channel = ch;
        return ch;
      }

      const { rabbitmqUrl } = getEnvConfig();
      if (rabbitmqUrl === 'memory') {
        const ch = createInMemoryChannel();
        await ch.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
        channel = ch;
        return ch;
      }

      const conn = await amqp.connect(rabbitmqUrl);
      conn.on('error', (err) => {
        posthogErrors.captureException(err, {
          service: 'eventBus.service',
          action: 'connectionError',
        });
      });
      conn.on('close', () => {
        connection = null;
        channel = null;
      });

      const ch = await conn.createChannel();
      ch.on('error', (err) => {
        posthogErrors.captureException(err, {
          service: 'eventBus.service',
          action: 'channelError',
        });
      });
      ch.on('close', () => {
        channel = null;
      });

      await ch.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
      connection = conn;
      channel = ch;
      return ch;
    } finally {
      connectingPromise = null;
    }
  })();

  return await connectingPromise;
}

// Publish a domain event to the RabbitMQ topic exchange
async function publishEvent<T = Record<string, any>>(
  eventType: string,
  payload: T,
  options: PublishEventOptions = {}
): Promise<DomainEventEnvelope<T>> {
  const envelope: DomainEventEnvelope<T> = {
    id: options.id || `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    type: eventType,
    occurredAt: new Date().toISOString(),
    payload,
  };

  try {
    const ch = await getChannel();
    const publishOpts: Record<string, any> = {
      persistent: true,
      contentType: 'application/json',
      messageId: envelope.id,
      timestamp: Date.now(),
    };
    if (typeof options.priority === 'number') {
      publishOpts.priority = options.priority;
    }
    if (options.headers) {
      publishOpts.headers = options.headers;
    }

    ch.publish(EVENTS_EXCHANGE, eventType, Buffer.from(JSON.stringify(envelope)), publishOpts);
    return envelope;
  } catch (err) {
    posthogErrors.captureException(err, {
      service: 'eventBus.service',
      action: 'publishEvent',
      eventType,
    });
    throw err;
  }
}

// Subscribe a durable queue to one or more domain event routing keys
async function subscribeToEvents(
  queueName: string,
  routingKeys: string[],
  handler: (envelope: DomainEventEnvelope, msg: any, ch: any) => Promise<void>,
  options: SubscribeOptions = {}
) {
  const ch = await getChannel();

  if (typeof options.prefetch === 'number' && typeof ch.prefetch === 'function') {
    await ch.prefetch(options.prefetch);
  }

  await ch.assertQueue(queueName, {
    durable: true,
    ...(options.arguments ? { arguments: options.arguments } : {}),
  });

  for (const key of routingKeys) {
    await ch.bindQueue(queueName, EVENTS_EXCHANGE, key);
  }

  return await ch.consume(queueName, async (msg) => {
    if (!msg) {
      return;
    }

    let envelope: DomainEventEnvelope;
    try {
      envelope = JSON.parse(msg.content.toString('utf8'));
    } catch (parseErr) {
      posthogErrors.captureException(parseErr, {
        service: 'eventBus.service',
        action: 'parseMessage',
        queueName,
      });
      // Reject without requeue (false, false) so malformed JSON doesn't loop forever
      ch.nack(msg, false, false);
      return;
    }

    try {
      await handler(envelope, msg, ch);
      if (!options.manualAck) {
        ch.ack(msg);
      }
    } catch (err) {
      posthogErrors.captureException(err, {
        service: 'eventBus.service',
        action: 'consumeHandler',
        queueName,
        eventType: envelope?.type,
        eventId: envelope?.id,
      });
      if (!options.manualAck) {
        // Reject without requeue (false, false) so malformed JSON doesn't loop forever
        ch.nack(msg, false, false);
      }
    }
  });
}

async function close() {
  const ch = channel;
  const conn = connection;
  channel = null;
  connection = null;
  connectingPromise = null;

  if (ch && typeof ch.close === 'function') {
    try {
      await ch.close();
    } catch {
      // Ignore already-closed channel errors
    }
  }
  if (conn && typeof conn.close === 'function') {
    try {
      await conn.close();
    } catch {
      // Ignore already-closed connection errors
    }
  }
}

function getEventBusConfig() {
  const { rabbitmqUrl } = getEnvConfig();
  return {
    rabbitmqUrl,
    exchangeName: EVENTS_EXCHANGE,
  };
}

export = {
  EVENTS_EXCHANGE,
  DomainEvents,
  setChannelFactory,
  getChannel,
  publishEvent,
  subscribeToEvents,
  close,
  getEventBusConfig,
};
