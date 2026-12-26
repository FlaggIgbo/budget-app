import { describe, it, before, after } from 'node:test';
import assert = require('node:assert');
import db = require('../models');
import { runMigrations } from '../services/infrastructure/migration-runner';
import {
  applyRuleToPastTransactions,
  handleRuleBackfillEvent,
  enqueueRuleBackfill,
} from '../services/jobs/rule-backfill.worker';
import syncWorker = require('../services/banking/sync.worker');
import eventBus = require('../services/events/eventBus.service');
import { createMockAmqpBroker } from './helpers/mockAmqp';

describe('Rule Backfill Worker & Sync Integration', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    await runMigrations(db.sequelize);
    const mockAmqp = createMockAmqpBroker();
    eventBus.setChannelFactory(mockAmqp.channelFactory);
  });

  after(() => {
    eventBus.setChannelFactory(null);
  });

  it('retroactively applies rule to past transactions while protecting manual user edits', async () => {
    const uniqueSuffix = Date.now().toString().slice(-7);
    const userPhone = `+1555${uniqueSuffix}`;
    const userEmail = `backfill.tester.${uniqueSuffix}@example.com`;
    const enrollmentId = `enr_backfill_${uniqueSuffix}`;

    const user = await db.User.create({
      firstName: 'Backfill',
      lastName: 'Tester',
      phone: userPhone,
      email: userEmail,
    });

    const enrollment = await db.Enrollment.create({
      enrollmentId,
      accessToken: 'access-token-test',
      userId: user.id,
      institutionName: 'Chase',
    });

    // Create a user rule: Target -> Groceries
    const rule = await db.Rule.create({
      userId: user.id,
      name: 'Target Groceries',
      priority: 1,
      matchType: 'ALL',
      conditions: [{ field: 'merchant', operator: 'contains', value: 'target' }],
      action: { type: 'SET_CATEGORY', targetCategory: 'Groceries' },
    });

    // 1. Unprotected transaction (category_source: 'plaid')
    const txn1 = await db.Transaction.create({
      transactionId: `txn_plaid_${uniqueSuffix}`,
      accountId: 'acc_1',
      enrollmentId,
      userId: user.id,
      date: '2026-12-20',
      description: 'Target Store',
      amount: -30.0,
      category: 'Shopping',
      categorySource: 'plaid',
    });

    // 2. Protected transaction with manual choice (category_source: 'user')
    const txn2 = await db.Transaction.create({
      transactionId: `txn_user_${uniqueSuffix}`,
      accountId: 'acc_1',
      enrollmentId,
      userId: user.id,
      date: '2026-12-21',
      description: 'Target Electronics',
      amount: -250.0,
      category: 'Entertainment',
      categorySource: 'user',
    });

    // 3. Unrelated transaction (does not match rule)
    const txn3 = await db.Transaction.create({
      transactionId: `txn_other_${uniqueSuffix}`,
      accountId: 'acc_1',
      enrollmentId,
      userId: user.id,
      date: '2026-12-22',
      description: 'Shell Gas Station',
      amount: -45.0,
      category: 'Transportation',
      categorySource: 'plaid',
    });

    try {
      // Run backfill without overwriteManual
      const result = await applyRuleToPastTransactions(user.id, rule.id, {
        overwriteManual: false,
      });

      assert.strictEqual(result.status, 'completed');
      assert.strictEqual(result.updatedCount, 1);

      // Verify txn1 was updated
      await txn1.reload();
      assert.strictEqual(txn1.category, 'Groceries');
      assert.strictEqual(txn1.categorySource, 'rule');
      assert.strictEqual(txn1.matchedRuleId, rule.id);

      // Verify txn2 was protected and untouched
      await txn2.reload();
      assert.strictEqual(txn2.category, 'Entertainment');
      assert.strictEqual(txn2.categorySource, 'user');
      assert.strictEqual(txn2.matchedRuleId, null);

      // Verify txn3 was untouched
      await txn3.reload();
      assert.strictEqual(txn3.category, 'Transportation');
      assert.strictEqual(txn3.categorySource, 'plaid');

      // Now run with overwriteManual: true
      const overwriteResult = await applyRuleToPastTransactions(user.id, rule.id, {
        overwriteManual: true,
      });
      assert.strictEqual(overwriteResult.updatedCount, 2); // Both txn1 and txn2

      await txn2.reload();
      assert.strictEqual(txn2.category, 'Groceries');
      assert.strictEqual(txn2.categorySource, 'rule');
      assert.strictEqual(txn2.matchedRuleId, rule.id);
    } finally {
      await db.Transaction.destroy({ where: { userId: user.id } });
      await rule.destroy();
      await enrollment.destroy();
      await user.destroy();
    }
  });

  it('applies user rules during live sync ahead of Plaid defaults', async () => {
    const uniqueSuffix = Date.now().toString().slice(-7);
    const user = await db.User.create({
      firstName: 'Sync',
      lastName: 'RuleTester',
      phone: `+1555${uniqueSuffix}`,
      email: `sync.rule.${uniqueSuffix}@example.com`,
    });

    const secretsVault = require('../services/banking/secrets.vault');
    const enrollment = await db.Enrollment.create({
      enrollmentId: `enr_sync_${uniqueSuffix}`,
      accessToken: secretsVault.encryptToken(`token_sync_${uniqueSuffix}`),
      institutionName: 'Chase',
      userId: user.id,
    });

    // User rule: Netflix -> Bills & Utilities (overriding default Entertainment)
    const rule = await db.Rule.create({
      userId: user.id,
      name: 'Netflix Bill',
      priority: 1,
      matchType: 'ALL',
      conditions: [{ field: 'merchant', operator: 'contains', value: 'netflix' }],
      action: { type: 'SET_CATEGORY', targetCategory: 'Bills & Utilities' },
    });

    const mockAccount = {
      id: `acc_sync_${uniqueSuffix}`,
      account_id: `acc_sync_${uniqueSuffix}`,
      name: 'Checking',
      mask: '1234',
      last_four: '1234',
      type: 'depository',
      subtype: 'checking',
      balances: { current: 1000 },
    };

    const mockTxn = {
      transaction_id: `txn_sync_netflix_${uniqueSuffix}`,
      account_id: mockAccount.id,
      date: '2026-12-25',
      name: 'NETFLIX.COM PAYMENT',
      merchant_name: 'Netflix',
      amount: 19.99, // Plaid positive expense -> normalized to -19.99
      personal_finance_category: { primary: 'ENTERTAINMENT', detailed: 'ENTERTAINMENT_TV' },
    };

    // Monkey-patch plaidAdapter.getAccounts and syncTransactions
    const bankAdapter = require('../services/banking/plaid.adapter');
    const originalGetAccounts = bankAdapter.getAccounts;
    const originalSyncTransactions = bankAdapter.syncTransactions;

    bankAdapter.getAccounts = async () => [mockAccount];
    bankAdapter.syncTransactions = async () => ({
      added: [bankAdapter.normalizeTransaction(mockTxn)],
      modified: [],
      removed: [],
      nextCursor: 'cursor_123',
      hasMore: false,
    });

    try {
      await syncWorker.syncEnrollmentData(enrollment, user.id);

      const savedTxn = await db.Transaction.findOne({
        where: { transactionId: mockTxn.transaction_id, userId: user.id },
      });

      assert.ok(savedTxn);
      // User rule won over Plaid ENTERTAINMENT
      assert.strictEqual(savedTxn.category, 'Bills & Utilities');
      assert.strictEqual(savedTxn.categorySource, 'rule');
      assert.strictEqual(savedTxn.matchedRuleId, rule.id);
    } finally {
      bankAdapter.getAccounts = originalGetAccounts;
      bankAdapter.syncTransactions = originalSyncTransactions;
      await db.Transaction.destroy({ where: { userId: user.id } });
      await db.Account.destroy({ where: { userId: user.id } });
      await rule.destroy();
      await enrollment.destroy();
      await user.destroy();
    }
  });

  it('handles rule.backfill.requested event envelopes cleanly', async () => {
    const envelope = {
      id: 'evt_test_123',
      type: eventBus.DomainEvents.RULE_BACKFILL_REQUESTED,
      payload: {
        userId: '00000000-0000-0000-0000-000000000000',
        ruleId: '00000000-0000-0000-0000-000000000000',
        overwriteManual: false,
      },
    };

    const res = await handleRuleBackfillEvent(envelope);
    assert.ok(res);
    assert.strictEqual(res.status, 'rule_not_found');
    assert.strictEqual(res.updatedCount, 0);

    const emptyRes = await handleRuleBackfillEvent(null);
    assert.strictEqual(emptyRes, null);
  });
});
