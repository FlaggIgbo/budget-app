import http = require('http');
import app = require('./app');
import db = require('./models');
import sandboxModule = require('./seed/sandbox');
const { seedSandboxUser } = sandboxModule;
import eventBus = require('./services/events/eventBus.service');
import outboxRelay = require('./services/events/outbox.relay');
import queueService = require('./services/jobs/queue.service');
import ruleBackfillWorker = require('./services/jobs/rule-backfill.worker');
import pushServiceModule = require('./push_service');
import posthogAi = require('./services/infrastructure/posthog-ai.service');
import posthogErrors = require('./services/infrastructure/posthog-errors.service');
import posthogLogs = require('./services/infrastructure/posthog-logs.service');
import { runMigrations } from './services/infrastructure/migration-runner';
import { backfillLegacyTransactions } from './services/infrastructure/transaction-schema';
const { pushQueue, pushConfigCheck } = pushServiceModule;
const PORT = process.env.PORT || 4000;
let server: http.Server | null = null;

/**
 * Flush pending telemetry sinks (PostHog errors, OpenTelemetry logs) before
 * calling `process.exit(1)` on a failed startup, without letting a hung
 * telemetry endpoint stall process shutdown forever.
 */
async function flushTelemetryWithTimeout(
  flushFns: Array<() => Promise<unknown>>,
  timeoutMs = 2000
): Promise<void> {
  let timerId: ReturnType<typeof setTimeout> | undefined;

  // Resolves after timeoutMs
  const timeoutPromise = new Promise<void>((resolve) => {
    timerId = setTimeout(resolve, timeoutMs);
  });

  // Resolves after all functions are called, doesn't push erroneous function responses
  // from the results output
  const executeFlushFns = () =>
    Promise.all(
      flushFns.map(async (flushFn) => {
        try {
          await flushFn();
        } catch (error) {
          console.error('Flush function failed:', error);
        }
      })
    );

  try {
    await Promise.race([executeFlushFns(), timeoutPromise]);
  } finally {
    clearTimeout(timerId);
  }
}

async function startServer(): Promise<void> {
  // 0. Fail fast (or warn loudly) before touching the DB or running migrations.
  //    Without this, a deployment with missing/invalid VAPID keys mutates the DB
  //    and then either aborts or looks healthy while silently dropping every push.
  const pushConfigStatus = pushConfigCheck.assertPushNotificationsConfigured();
  posthogLogs.emit(pushConfigStatus.configured ? 'info' : 'warn', 'push_config_checked', {
    pushConfigured: pushConfigStatus.configured,
    pushEphemeral: pushConfigStatus.ephemeral,
  });

  // 1. Verify PostgreSQL connectivity before accepting traffic
  await db.sequelize.authenticate();

  // 2. Apply pending versioned migrations unless run externally in a deploy step
  if (process.env.SKIP_STARTUP_MIGRATIONS !== 'true') {
    await runMigrations(db.sequelize);
  }

  // 2b. Backfill canonical descriptions/categories for legacy transactions
  const backfilled = await backfillLegacyTransactions(db.Transaction);
  if (backfilled > 0) {
    console.log(`Backfilled categorization for ${backfilled} legacy transaction(s).`);
  }

  console.log('Database ready.');
  posthogLogs.emit('info', 'database_ready');

  // 3. Start RabbitMQ event consumers & transactional outbox relay
  try {
    await queueService.startSyncConsumer();
    await pushQueue.startPushConsumer();
    await ruleBackfillWorker.startRuleBackfillConsumer();
    outboxRelay.startOutboxRelay();
    console.log(
      'RabbitMQ event consumers & transactional outbox relay started (bank sync, push notifications & rule backfills).'
    );
    posthogLogs.emit('info', 'background_consumers_ready');
  } catch (err) {
    console.error('Failed to start RabbitMQ consumers:', err.message);
    posthogLogs.emit('error', 'background_consumers_start_failed');
  }

  // 4. Seed sandbox users in non-production environments
  await seedSandboxUser();

  // 5. Only bind the HTTP listener after DB readiness & migrations succeed
  server = app.listen(PORT, () => {
    console.log(`Server listening on port ${PORT}`);
    posthogLogs.emit('info', 'server_listening', { port: Number(PORT) });
  });
}

async function shutdown() {
  outboxRelay.stopOutboxRelay();
  await eventBus.close();
  await posthogAi.shutdown();
  await posthogErrors.shutdown();
  await posthogLogs.shutdown();
  if (server) {
    server.close(() => process.exit(0));
  } else {
    process.exit(0);
  }
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (require.main === module) {
  startServer().catch(async (err) => {
    console.error('Server startup failed:', err instanceof Error ? err.message : err);
    posthogLogs.emit('error', 'server_startup_failed');
    await flushTelemetryWithTimeout([
      () => posthogErrors.shutdown(),
      () => posthogLogs.shutdown(),
    ]).catch(() => {
      // Never block process exit if telemetry flushing fails
    });
    process.exit(1);
  });
}

export = { startServer, flushTelemetryWithTimeout };
