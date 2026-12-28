import envConfigModule = require('../config/env.config');
const { getEnvConfig } = envConfigModule;
import pushWorker = require('./push.worker');
import eventBus = require('../services/events/eventBus.service');
import {
  BudgetAlertRule,
  isNotificationType,
  NotificationType,
  resolveBudgetAlertRule,
} from '../services/notifications/notification.types';
import posthogErrors = require('../services/infrastructure/posthog-errors.service');

// ============================================================================
// PUSH MICROSERVICE RABBITMQ CONSUMER & QUEUE (`budget_app.push_notifications`)
// Subscribes to domain events on `budget_app.events`:
//   - `bank.sync.completed` -> sends bank sync push notification
//   - `plaid.webhook.item_error` -> sends bank reconnection alert
//   - `push.notification.requested` -> delivers explicit push notifications
// Manages retries via RabbitMQ re-publishing and routes exhausted messages to
// the Dead-Letter Queue (`budget_app.push_notifications.dlq`).
// ============================================================================

const PUSH_QUEUE_NAME = 'budget_app.push_notifications';
const PUSH_RETRY_QUEUE_NAME = 'budget_app.push_notifications.retry';
const PUSH_DLQ_NAME = 'budget_app.push_notifications.dlq';
const PUSH_MAX_RETRIES = 3;

const SUBSCRIBED_ROUTING_KEYS = [
  eventBus.DomainEvents.BANK_SYNC_COMPLETED,
  eventBus.DomainEvents.BANK_CHECKING_DEPOSIT_DETECTED,
  eventBus.DomainEvents.PLAID_ITEM_ERROR,
  eventBus.DomainEvents.BUDGET_THRESHOLD_CROSSED,
  eventBus.DomainEvents.PUSH_NOTIFICATION_REQUESTED,
];

const CHECKING_DEPOSIT_DEDUPE_TTL_SECONDS = 24 * 60 * 60; // 24 hours
const BUDGET_ALERT_FALLBACK_DEDUPE_SECONDS = 5 * 60; // when an alert arrives after its month ended

function formatAlertMoney(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value)) {
    return '$0.00';
  }
  return `$${Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

// Seconds remaining until the alert's month ends across all west-of-UTC timezones (+12h past
// UTC month-end), so the month-scoped Redis delivery-dedupe key (`budget:<cat>:<YYYY-MM>:<thr>`)
// covers the full local month even in US/Pacific or Hawaii without colliding with next month's key.
const WEST_OF_UTC_MAX_OFFSET_HOURS = 12;

function secondsUntilMonthEnd(month) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(month || '').trim());
  if (!match) {
    return BUDGET_ALERT_FALLBACK_DEDUPE_SECONDS;
  }

  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const monthEnd = Date.UTC(year, monthIndex + 1, 1, WEST_OF_UTC_MAX_OFFSET_HOURS, 0, 0, 0);
  const ttl = Math.floor((monthEnd - Date.now()) / 1000);
  return ttl > 0 ? ttl : BUDGET_ALERT_FALLBACK_DEDUPE_SECONDS;
}

/**
 * Copy for a budget threshold push, selected by notification type instead of
 * comparing the threshold number to magic values. Returns null for a type that
 * has no budget copy (e.g. a future non-percentage alert added to the enum).
 */
function budgetAlertCopy(
  rule: BudgetAlertRule,
  copy: { category: string; displayPercent: number; spent: string; available: string }
): { title: string; body: string } | null {
  switch (rule.notificationType) {
    case NotificationType.Budget80PercentHit:
      return {
        title: `${copy.category} budget at ${copy.displayPercent}%`,
        body: `Spent ${copy.spent} of your ${copy.available} ${copy.category} budget this month.`,
      };
    case NotificationType.Budget100PercentHit:
      return {
        title: `You've used your ${copy.category} budget`,
        body: `Spent ${copy.spent} of ${copy.available} for ${copy.category} this month.`,
      };
    default:
      return null;
  }
}

// Publish a `push.notification.requested` domain event onto RabbitMQ
async function enqueuePushNotificationJob(userId, notification, options: Record<string, any> = {}) {
  const attempt = Number.isInteger(options.attempt) ? options.attempt : 0;
  const maxRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : PUSH_MAX_RETRIES;

  const payload = {
    userId,
    source: options.source || 'system',
    notificationType: isNotificationType(options.notificationType)
      ? options.notificationType
      : null,
    notification: {
      title: notification?.title || 'Budget App',
      body: notification?.body || '',
      url: notification?.url || '/dashboard',
      tag: notification?.tag || 'budget-app-notification',
      icon: notification?.icon || '/icons/icon-192x192.png',
      data: notification?.data || {},
    },
    dedupeKey: options.dedupeKey || null,
    dedupeTtlSeconds: options.dedupeTtlSeconds,
    ttl: options.ttl,
    urgency: options.urgency || 'normal',
    targetEndpoints: Array.isArray(options.targetEndpoints) ? options.targetEndpoints : null,
    attempt,
    maxRetries,
  };

  return await eventBus.publishEvent(eventBus.DomainEvents.PUSH_NOTIFICATION_REQUESTED, payload, {
    id: options.id,
  });
}

// Translate any subscribed domain event envelope into a push job payload
function mapEventToPushJob(envelope) {
  const payload = envelope?.payload || {};

  if (envelope?.type === eventBus.DomainEvents.BANK_SYNC_COMPLETED) {
    const syncedCount = Number(payload.syncedCount) || 0;
    if (!payload.userId || syncedCount <= 0) {
      return null;
    }
    const dayKey = new Date().toISOString().slice(0, 10);
    const source = payload.source || 'sync';
    return {
      id: envelope.id,
      queue: PUSH_QUEUE_NAME,
      userId: payload.userId,
      source: `sync:${source}`,
      notificationType: NotificationType.BankSyncCompleted,
      notification: {
        title: 'Bank accounts synced',
        body: `Updated balances and transactions across ${syncedCount} connected ${syncedCount === 1 ? 'bank' : 'banks'}.`,
        url: '/dashboard',
        tag: 'budget-app-bank-sync',
        icon: '/icons/icon-192x192.png',
        data: { enrollmentId: payload.enrollmentId || null },
      },
      dedupeKey: `sync:${source}:${dayKey}`,
      attempt: Number.isInteger(payload.attempt) ? payload.attempt : 0,
      maxRetries: Number.isInteger(payload.maxRetries) ? payload.maxRetries : PUSH_MAX_RETRIES,
      targetEndpoints: Array.isArray(payload.targetEndpoints) ? payload.targetEndpoints : null,
      urgency: 'normal',
    };
  }

  if (envelope?.type === eventBus.DomainEvents.BANK_CHECKING_DEPOSIT_DETECTED) {
    const amount = Number(payload.amount) || 0;
    if (!payload.userId || amount <= 0) {
      return null;
    }
    const accountName = payload.accountName || 'Checking Account';
    const description = payload.description || 'Deposit';
    const formattedAmount = amount.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const txnKey = payload.transactionId || envelope.id;
    return {
      id: envelope.id,
      queue: PUSH_QUEUE_NAME,
      userId: payload.userId,
      source: 'bank:checking_deposit',
      notificationType: NotificationType.CheckingDepositDetected,
      notification: {
        title: `Money added to ${accountName}`,
        body: `+$${formattedAmount} — ${description}`,
        url: '/dashboard',
        tag: `budget-app-checking-deposit-${txnKey}`,
        icon: '/icons/icon-192x192.png',
        data: {
          enrollmentId: payload.enrollmentId || null,
          accountId: payload.accountId || null,
          transactionId: payload.transactionId || null,
          amount,
        },
      },
      dedupeKey: `checking_deposit:${txnKey}`,
      dedupeTtlSeconds: CHECKING_DEPOSIT_DEDUPE_TTL_SECONDS,
      attempt: Number.isInteger(payload.attempt) ? payload.attempt : 0,
      maxRetries: Number.isInteger(payload.maxRetries) ? payload.maxRetries : PUSH_MAX_RETRIES,
      targetEndpoints: Array.isArray(payload.targetEndpoints) ? payload.targetEndpoints : null,
      urgency: 'high',
    };
  }

  if (envelope?.type === eventBus.DomainEvents.PLAID_ITEM_ERROR) {
    if (!payload.userId) {
      return null;
    }
    const institutionLabel = payload.institutionName || 'a connected bank';
    const dayKey = new Date().toISOString().slice(0, 10);
    return {
      id: envelope.id,
      queue: PUSH_QUEUE_NAME,
      userId: payload.userId,
      source: `plaid:${payload.webhookCode || 'item_error'}`,
      notificationType: NotificationType.PlaidItemError,
      notification: {
        title: 'Bank connection needs attention',
        body: `Please reconnect ${institutionLabel} to keep your balances and transactions up to date.`,
        url: '/bank-accounts',
        tag: `budget-app-bank-error-${payload.enrollmentId || 'item'}`,
        icon: '/icons/icon-192x192.png',
        data: {
          enrollmentId: payload.enrollmentId || null,
          webhookCode: payload.webhookCode || null,
        },
      },
      dedupeKey: `plaid_error:${payload.enrollmentId || 'item'}:${dayKey}`,
      attempt: Number.isInteger(payload.attempt) ? payload.attempt : 0,
      maxRetries: Number.isInteger(payload.maxRetries) ? payload.maxRetries : PUSH_MAX_RETRIES,
      targetEndpoints: Array.isArray(payload.targetEndpoints) ? payload.targetEndpoints : null,
      urgency: 'high',
    };
  }

  if (envelope?.type === eventBus.DomainEvents.BUDGET_THRESHOLD_CROSSED) {
    if (!payload.userId) {
      return null;
    }

    // `notificationType` (e.g. `budget_80_percent_hit`) is the canonical selector;
    // legacy payloads that only carry `threshold` still resolve to the same rule.
    const rule = resolveBudgetAlertRule(payload);
    if (!rule) {
      return null;
    }

    const threshold = rule.thresholdPercent;
    const category = payload.category || 'A category';
    const month = payload.month || null;

    const spent = formatAlertMoney(payload.netSpent);
    const available = formatAlertMoney(payload.totalAvailable);
    const rawPercentUsed = Number(payload.percentUsed);
    const displayPercent =
      Number.isFinite(rawPercentUsed) && rawPercentUsed >= threshold
        ? Math.floor(rawPercentUsed)
        : threshold;
    const categorySlug =
      String(category)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'category';

    const copy = budgetAlertCopy(rule, { category, displayPercent, spent, available });
    if (!copy) {
      return null;
    }

    return {
      id: envelope.id,
      queue: PUSH_QUEUE_NAME,
      userId: payload.userId,
      source: 'budget:threshold',
      notificationType: rule.notificationType,
      notification: {
        title: copy.title,
        body: copy.body,
        url: '/budgets',
        // Scoped to (category, month) without threshold so a 100% alert replaces an unread 80% banner
        tag: `budget-alert-${categorySlug}-${month || 'current'}`,
        icon: '/icons/icon-192x192.png',
        data: {
          notificationType: rule.notificationType,
          scope: rule.scope,
          category,
          month,
          threshold,
          percentUsed: Number.isFinite(rawPercentUsed) ? rawPercentUsed : null,
          netSpent: Number(payload.netSpent) || 0,
          totalAvailable: Number(payload.totalAvailable) || 0,
        },
      },
      // Mirrors the durable ledger key: at most one alert per (category, month, threshold)
      dedupeKey: `budget:${category}:${month || 'current'}:${threshold}`,
      dedupeTtlSeconds: secondsUntilMonthEnd(month),
      attempt: Number.isInteger(payload.attempt) ? payload.attempt : 0,
      maxRetries: Number.isInteger(payload.maxRetries) ? payload.maxRetries : PUSH_MAX_RETRIES,
      targetEndpoints: Array.isArray(payload.targetEndpoints) ? payload.targetEndpoints : null,
      urgency: rule.urgency,
    };
  }

  // Default: `push.notification.requested` (or retry message)
  if (!payload.userId) {
    return null;
  }

  return {
    id: envelope.id,
    queue: PUSH_QUEUE_NAME,
    userId: payload.userId,
    source: payload.source || 'system',
    // Preserved so retries and generic producers keep a typed notification identity
    notificationType: isNotificationType(payload.notificationType)
      ? payload.notificationType
      : null,
    notification: {
      title: payload.notification?.title || 'Budget App',
      body: payload.notification?.body || '',
      url: payload.notification?.url || '/dashboard',
      tag: payload.notification?.tag || 'budget-app-notification',
      icon: payload.notification?.icon || '/icons/icon-192x192.png',
      data: payload.notification?.data || {},
    },
    dedupeKey: payload.dedupeKey || null,
    dedupeTtlSeconds: payload.dedupeTtlSeconds,
    ttl: payload.ttl,
    urgency: payload.urgency || 'normal',
    targetEndpoints: Array.isArray(payload.targetEndpoints) ? payload.targetEndpoints : null,
    attempt: Number.isInteger(payload.attempt) ? payload.attempt : 0,
    maxRetries: Number.isInteger(payload.maxRetries) ? payload.maxRetries : PUSH_MAX_RETRIES,
  };
}

// Process a single push event consumed from RabbitMQ, handling retries and DLQ routing
async function handlePushEvent(envelope, ch) {
  const job = mapEventToPushJob(envelope);
  if (!job) {
    return { status: 'ignored' };
  }

  const result = await pushWorker.processPushJob(job);

  if (result.status === 'retry_needed' && result.retryableEndpoints.length > 0) {
    const nextAttempt = (job.attempt || 0) + 1;
    const retryEndpoints = result.retryableEndpoints.map((entry) => entry.endpoint);
    const maxRetries = Number.isInteger(job.maxRetries) ? job.maxRetries : PUSH_MAX_RETRIES;

    if (nextAttempt <= maxRetries) {
      // Exponential backoff: 1s, 2s, 4s... capped at 60s
      const backoffMs = Math.min(60000, 1000 * 2 ** (nextAttempt - 1));
      const retryEnvelope = {
        id: job.id,
        type: eventBus.DomainEvents.PUSH_NOTIFICATION_REQUESTED,
        occurredAt: new Date().toISOString(),
        payload: {
          ...job,
          attempt: nextAttempt,
          targetEndpoints: retryEndpoints,
          backoffMs,
          requeuedAt: new Date().toISOString(),
        },
      };

      // Route through the TTL+DLX retry delay queue so RabbitMQ enforces backoffMs
      // before dead-lettering the message back to PUSH_QUEUE_NAME
      await ch.assertQueue(PUSH_RETRY_QUEUE_NAME, {
        durable: true,
        arguments: {
          'x-dead-letter-exchange': '',
          'x-dead-letter-routing-key': PUSH_QUEUE_NAME,
        },
      });
      ch.sendToQueue(PUSH_RETRY_QUEUE_NAME, Buffer.from(JSON.stringify(retryEnvelope)), {
        persistent: true,
        contentType: 'application/json',
        messageId: job.id,
        expiration: String(backoffMs),
      });

      return {
        ...result,
        status: 'requeued',
        nextAttempt,
        backoffMs,
      };
    }

    // Retries exhausted — route to RabbitMQ Dead-Letter Queue
    const dlqRecord = {
      ...job,
      queue: PUSH_DLQ_NAME,
      failedAt: new Date().toISOString(),
      retryableEndpoints: result.retryableEndpoints,
    };
    ch.sendToQueue(PUSH_DLQ_NAME, Buffer.from(JSON.stringify(dlqRecord)), {
      persistent: true,
      contentType: 'application/json',
      messageId: job.id,
    });

    posthogErrors.captureException(
      new Error(`Push job ${job.id} exhausted ${maxRetries} retries and moved to DLQ`),
      {
        service: 'push_service.queue',
        action: 'handlePushEvent',
        jobId: job.id,
        userId: job.userId,
      }
    );

    return {
      ...result,
      status: 'dead_lettered',
    };
  }

  return result;
}

// Start the active RabbitMQ consumer for `budget_app.push_notifications`
async function startPushConsumer() {
  const ch = await eventBus.getChannel();
  await ch.assertQueue(PUSH_DLQ_NAME, { durable: true });

  return await eventBus.subscribeToEvents(
    PUSH_QUEUE_NAME,
    SUBSCRIBED_ROUTING_KEYS,
    async (envelope, _msg, activeChannel) => {
      await handlePushEvent(envelope, activeChannel);
    },
    { prefetch: 10 }
  );
}

function getPushQueueConfig() {
  const { rabbitmqUrl } = getEnvConfig();
  return {
    rabbitmqUrl,
    exchangeName: eventBus.EVENTS_EXCHANGE,
    pushQueueName: PUSH_QUEUE_NAME,
    pushDlqName: PUSH_DLQ_NAME,
    routingKeys: [...SUBSCRIBED_ROUTING_KEYS],
    pushMaxRetries: PUSH_MAX_RETRIES,
  };
}

export = {
  PUSH_QUEUE_NAME,
  PUSH_RETRY_QUEUE_NAME,
  PUSH_DLQ_NAME,
  PUSH_MAX_RETRIES,
  SUBSCRIBED_ROUTING_KEYS,
  NotificationType,
  enqueuePushNotificationJob,
  mapEventToPushJob,
  handlePushEvent,
  startPushConsumer,
  getPushQueueConfig,
};
