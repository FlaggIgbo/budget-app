import { describe, it, before } from 'node:test';
import assert = require('node:assert');
import db = require('../models');
import { getMigrationStatus, runMigrations } from '../services/infrastructure/migration-runner';

describe('Transaction schema & Umzug versioned migrations', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
  });

  it('defines raw Plaid, location, pending, and provenance columns on Transaction model', () => {
    const attrs = db.Transaction.getAttributes();

    assert.strictEqual(attrs.rawDescription.field, 'raw_description');
    assert.strictEqual(attrs.plaidMerchantName.field, 'plaid_merchant_name');
    assert.strictEqual(attrs.plaidCategory.field, 'plaid_category');
    assert.strictEqual(attrs.plaidDetailedCategory.field, 'plaid_detailed_category');
    assert.strictEqual(attrs.location.field, 'location');
    assert.strictEqual(attrs.pending.field, 'pending');
    assert.strictEqual(attrs.pending.defaultValue, false);
    assert.strictEqual(attrs.categorySource.field, 'category_source');
    assert.strictEqual(attrs.categorySource.defaultValue, 'plaid');
    assert.strictEqual(attrs.descriptionSource.field, 'description_source');
    assert.strictEqual(attrs.descriptionSource.defaultValue, 'plaid');
    assert.strictEqual(attrs.category.defaultValue, 'Other');
  });

  it('applies initial schema migration idempotently and tracks it in SequelizeMeta', async () => {
    // Drop SequelizeMeta + tables to verify clean migration from scratch
    await db.sequelize.query(`
      DROP TABLE IF EXISTS "SequelizeMeta" CASCADE;
      DROP TABLE IF EXISTS "outbox_events" CASCADE;
      DROP TABLE IF EXISTS "push_subscriptions" CASCADE;
      DROP TABLE IF EXISTS "transactions" CASCADE;
      DROP TABLE IF EXISTS "accounts" CASCADE;
      DROP TABLE IF EXISTS "enrollments" CASCADE;
      DROP TABLE IF EXISTS "users" CASCADE;
    `);

    const firstRun = await runMigrations(db.sequelize);
    assert.ok(
      firstRun.length >= 2,
      'expected initial schema and transactions optimization migrations'
    );
    assert.strictEqual(firstRun[0].name, '00000000000000-initial-schema.ts');
    assert.strictEqual(firstRun[1].name, '00000000000001-transactions-date-and-composite-index.ts');

    const status = await getMigrationStatus(db.sequelize);
    assert.ok(status.executed.includes('00000000000000-initial-schema.ts'));
    assert.ok(status.executed.includes('00000000000001-transactions-date-and-composite-index.ts'));
    assert.deepStrictEqual(status.pending, []);

    // Verify passkey columns on users and raw Plaid/provenance columns + native DATE type on transactions
    const queryInterface = db.sequelize.getQueryInterface();
    const userCols = await queryInterface.describeTable('users');
    assert.ok(userCols.passkey_credential_id);
    assert.ok(userCols.passkey_public_key);
    assert.ok(userCols.passkey_counter);

    const txnCols = await queryInterface.describeTable('transactions');
    assert.strictEqual(txnCols.date.type, 'DATE');
    assert.ok(txnCols.raw_description);
    assert.ok(txnCols.plaid_merchant_name);
    assert.ok(txnCols.plaid_category);
    assert.ok(txnCols.plaid_detailed_category);
    assert.ok(txnCols.location);
    assert.ok(txnCols.pending);
    assert.ok(txnCols.category_source);
    assert.ok(txnCols.description_source);

    // Verify composite index exists and redundant standalone indexes were dropped
    const [indexes] = (await db.sequelize.query(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'transactions';
    `)) as [Array<{ indexname: string }>, unknown];
    const indexNames = indexes.map((i) => i.indexname);
    assert.ok(indexNames.includes('transactions_user_id_date_id_idx'));
    assert.ok(!indexNames.includes('transactions_user_id'));
    assert.ok(!indexNames.includes('transactions_date'));

    // Re-running migrations is a no-op
    const secondRun = await runMigrations(db.sequelize);
    assert.deepStrictEqual(secondRun, []);
  });
});
