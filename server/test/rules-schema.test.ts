import { describe, it, before } from 'node:test';
import assert = require('node:assert');
import db = require('../models');
import { runMigrations } from '../services/infrastructure/migration-runner';

describe('Rules schema & migration', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    await runMigrations(db.sequelize);
  });

  it('defines rules model with conditions, action, and priority attributes', () => {
    const ruleAttrs = db.Rule.getAttributes();

    assert.strictEqual(ruleAttrs.userId.field, 'user_id');
    assert.strictEqual(ruleAttrs.matchType.field, 'match_type');
    assert.strictEqual(ruleAttrs.matchType.defaultValue, 'ALL');
    assert.strictEqual(ruleAttrs.priority.defaultValue, 0);
    assert.ok(ruleAttrs.conditions);
    assert.ok(ruleAttrs.action);

    const txnAttrs = db.Transaction.getAttributes();
    assert.strictEqual(txnAttrs.matchedRuleId.field, 'matched_rule_id');
  });

  it('creates rules table and matched_rule_id column in database', async () => {
    const queryInterface = db.sequelize.getQueryInterface();
    const ruleCols = await queryInterface.describeTable('rules');

    assert.ok(ruleCols.id);
    assert.ok(ruleCols.user_id);
    assert.ok(ruleCols.name);
    assert.ok(ruleCols.priority);
    assert.ok(ruleCols.match_type);
    assert.ok(ruleCols.conditions);
    assert.ok(ruleCols.action);

    const txnCols = await queryInterface.describeTable('transactions');
    assert.ok(txnCols.matched_rule_id);

    const [indexes] = (await db.sequelize.query(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'rules';
    `)) as [Array<{ indexname: string }>, unknown];
    const indexNames = indexes.map((i) => i.indexname);
    assert.ok(indexNames.includes('rules_user_id_priority_idx'));
  });

  it('persists and associates a rule with a user and transactions', async () => {
    const uniqueSuffix = Date.now().toString().slice(-7);
    const userPhone = `+1555${uniqueSuffix}`;
    const userEmail = `rule.tester.${uniqueSuffix}@example.com`;
    const enrollmentId = `enr_test_rule_${uniqueSuffix}`;
    const txnId = `txn_test_rule_${uniqueSuffix}`;

    // Create test user and enrollment
    const user = await db.User.create({
      firstName: 'Rule',
      lastName: 'Tester',
      phone: userPhone,
      email: userEmail,
    });

    const enrollment = await db.Enrollment.create({
      enrollmentId,
      accessToken: 'access-test-token',
      userId: user.id,
      institutionName: 'Chase',
    });

    let rule: any;
    let txn: any;
    try {
      rule = await db.Rule.create({
        userId: user.id,
        name: 'Target Groceries',
        priority: 1,
        matchType: 'ALL',
        conditions: [
          { field: 'merchant', operator: 'contains', value: 'target' },
          { field: 'amount', operator: 'lt', value: 0 },
        ],
        action: {
          type: 'SET_CATEGORY',
          targetCategory: 'Groceries',
        },
      });

      assert.ok(rule.id);
      assert.strictEqual(rule.name, 'Target Groceries');
      assert.strictEqual(rule.conditions.length, 2);
      assert.strictEqual(rule.action.targetCategory, 'Groceries');

      // Create a transaction matching the rule
      txn = await db.Transaction.create({
        transactionId: txnId,
        accountId: 'acc_test_rule',
        enrollmentId,
        userId: user.id,
        date: '2026-12-25',
        description: 'Target',
        amount: -45.5,
        category: 'Groceries',
        categorySource: 'rule',
        matchedRuleId: rule.id,
      });

      assert.strictEqual(txn.matchedRuleId, rule.id);

      // Verify cascade/association
      const userRules = await db.Rule.findAll({
        where: { userId: user.id },
        order: [['priority', 'ASC']],
      });
      assert.strictEqual(userRules.length, 1);
      assert.strictEqual(userRules[0].id, rule.id);
    } finally {
      if (txn) await txn.destroy();
      if (rule) await rule.destroy();
      await enrollment.destroy();
      await user.destroy();
    }
  });
});
