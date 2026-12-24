import { DataTypes } from 'sequelize';
import app = require('./app');
import db = require('./models');
import sandboxModule = require('./seed/sandbox');
const { seedSandboxUser } = sandboxModule;
import eventBus = require('./services/events/eventBus.service');
import outboxRelay = require('./services/events/outbox.relay');
import queueService = require('./services/jobs/queue.service');
import pushServiceModule = require('./push_service');
import posthogAi = require('./services/infrastructure/posthog-ai.service');
import posthogErrors = require('./services/infrastructure/posthog-errors.service');
import posthogLogs = require('./services/infrastructure/posthog-logs.service');
import {
  backfillLegacyTransactions,
  ensureTransactionColumns,
} from './services/infrastructure/transaction-schema';
const { pushQueue } = pushServiceModule;

// Ensure existing users tables gain passkey columns cleanly without destructive sync
async function ensurePasskeyColumns() {
  const queryInterface = db.sequelize.getQueryInterface();
  const tableDesc = await queryInterface.describeTable('users');

  const columnsToAdd = [
    {
      name: 'passkey_credential_id',
      definition: { type: DataTypes.STRING(512), allowNull: true, unique: true },
    },
    {
      name: 'passkey_public_key',
      definition: { type: DataTypes.TEXT, allowNull: true },
    },
    {
      name: 'passkey_algorithm',
      definition: { type: DataTypes.INTEGER, allowNull: true },
    },
    {
      name: 'passkey_counter',
      definition: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    },
    {
      name: 'passkey_transports',
      definition: { type: DataTypes.JSONB, allowNull: true },
    },
    {
      name: 'passkey_created_at',
      definition: { type: DataTypes.DATE, allowNull: true },
    },
  ];

  for (const col of columnsToAdd) {
    if (!tableDesc[col.name]) {
      await queryInterface.addColumn('users', col.name, col.definition);
    }
  }
}

// Start database, RabbitMQ event consumers, and HTTP server
db.sequelize
  .sync()
  .then(() => ensurePasskeyColumns())
  .then(() => ensureTransactionColumns(db.sequelize))
  .then(() => backfillLegacyTransactions(db.Transaction))
  .then(async () => {
    console.log('Database synced.');
    posthogLogs.emit('info', 'database_ready');
    try {
      await queueService.startSyncConsumer();
      await pushQueue.startPushConsumer();
      outboxRelay.startOutboxRelay();
      console.log(
        'RabbitMQ event consumers & transactional outbox relay started (bank sync & push notifications).'
      );
      posthogLogs.emit('info', 'background_consumers_ready');
    } catch (err) {
      console.error('Failed to start RabbitMQ consumers:', err.message);
      posthogLogs.emit('error', 'background_consumers_start_failed');
    }
    return seedSandboxUser();
  })
  .catch((err) => {
    console.error('Database sync failed:', err.message);
  });

const PORT = process.env.PORT || 4000;
const server = app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
  posthogLogs.emit('info', 'server_listening', { port: Number(PORT) });
});

async function shutdown() {
  outboxRelay.stopOutboxRelay();
  await eventBus.close();
  await posthogAi.shutdown();
  await posthogErrors.shutdown();
  await posthogLogs.shutdown();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
