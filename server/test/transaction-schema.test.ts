import { describe, it } from 'node:test';
import assert = require('node:assert');
import db = require('../models');
import {
  ensureTransactionColumns,
  TRANSACTION_COLUMNS_TO_ENSURE,
} from '../services/infrastructure/transaction-schema';

describe('Transaction schema & non-destructive column migration', () => {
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

  it('adds only missing columns on existing transactions tables (idempotent)', async () => {
    const addedCalls: Array<{ table: string; name: string }> = [];
    const existingColumns: Record<string, object> = {
      id: {},
      transaction_id: {},
      raw_description: {},
      pending: {},
    };

    const fakeSequelize: any = {
      getQueryInterface: () => ({
        describeTable: async (table: string) => {
          assert.strictEqual(table, 'transactions');
          return existingColumns;
        },
        addColumn: async (table: string, name: string) => {
          addedCalls.push({ table, name });
          existingColumns[name] = {};
        },
      }),
    };

    const firstRun = await ensureTransactionColumns(fakeSequelize);
    assert.strictEqual(firstRun.length, TRANSACTION_COLUMNS_TO_ENSURE.length - 2);
    assert.ok(!firstRun.includes('raw_description'));
    assert.ok(!firstRun.includes('pending'));
    assert.ok(firstRun.includes('category_source'));
    assert.ok(firstRun.includes('description_source'));
    assert.ok(firstRun.includes('location'));

    const secondRun = await ensureTransactionColumns(fakeSequelize);
    assert.deepStrictEqual(secondRun, []);
    assert.strictEqual(addedCalls.length, firstRun.length);
  });
});
