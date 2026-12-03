import { Op } from 'sequelize';
import db = require('../../models');
import eventBus = require('./eventBus.service');
import posthogErrors = require('../infrastructure/posthog-errors.service');

// ============================================================================
// TRANSACTIONAL OUTBOX RELAY WORKER
// Polls unpublished rows from PostgreSQL `outbox_events` using
// `FOR UPDATE SKIP LOCKED` (multi-replica safe), publishes them to RabbitMQ,
// and marks `published_at` so domain events are never lost on broker downtime.
// ============================================================================

const DEFAULT_POLL_INTERVAL_MS = 2000;
const DEFAULT_BATCH_SIZE = 50;
const MAX_OUTBOX_ATTEMPTS = 10;

let pollTimer: NodeJS.Timeout | null = null;
let flushing = false;

async function flushOutboxBatch(limit = DEFAULT_BATCH_SIZE) {
  if (flushing) {
    return { published: 0, failed: 0, skipped: true };
  }

  flushing = true;
  let published = 0;
  let failed = 0;

  try {
    await db.sequelize.transaction(async (t) => {
      const pendingEvents = await db.OutboxEvent.findAll({
        where: {
          publishedAt: null,
          attempts: { [Op.lt]: MAX_OUTBOX_ATTEMPTS },
        },
        order: [['createdAt', 'ASC']],
        limit,
        lock: t.LOCK.UPDATE,
        skipLocked: true, // Skip rows locked by another worker so replicas don't double-send
        transaction: t,
      });

      for (const row of pendingEvents) {
        try {
          await eventBus.publishEvent(row.eventType, row.payload, {
            id: row.id,
            ...(typeof row.priority === 'number' ? { priority: row.priority } : {}),
          });
          await row.update(
            {
              publishedAt: new Date(),
              attempts: (row.attempts || 0) + 1,
              lastError: null,
            },
            { transaction: t }
          );
          published += 1;
        } catch (err) {
          failed += 1;
          await row.update(
            {
              attempts: (row.attempts || 0) + 1,
              lastError: err?.message || String(err),
            },
            { transaction: t }
          );
          posthogErrors.captureException(err, {
            service: 'outbox.relay',
            action: 'publishOutboxEvent',
            outboxEventId: row.id,
            eventType: row.eventType,
          });
        }
      }
    });
  } catch (err) {
    posthogErrors.captureException(err, {
      service: 'outbox.relay',
      action: 'flushOutboxBatch',
    });
  } finally {
    flushing = false;
  }

  return { published, failed, skipped: false };
}

function nudgeOutboxRelay() {
  if (process.env.NODE_ENV === 'test') {
    return;
  }
  void flushOutboxBatch();
}

function startOutboxRelay(intervalMs = DEFAULT_POLL_INTERVAL_MS) {
  if (pollTimer) {
    return;
  }
  pollTimer = setInterval(() => {
    void flushOutboxBatch();
  }, intervalMs);
  pollTimer.unref(); // Allow Node to exit even if this timer is still active
  void flushOutboxBatch();
}

function stopOutboxRelay() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export = {
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_BATCH_SIZE,
  MAX_OUTBOX_ATTEMPTS,
  flushOutboxBatch,
  nudgeOutboxRelay,
  startOutboxRelay,
  stopOutboxRelay,
};
