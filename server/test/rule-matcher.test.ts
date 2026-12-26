import { describe, it } from 'node:test';
import assert = require('node:assert');
import {
  evaluateCondition,
  matchesRule,
  evaluateRules,
  EvaluatableRule,
  MatchableTransaction,
} from '../services/rules/matcher';
import { categorizeTransaction } from '../services/categorization';

describe('Predicate Matcher & Rule Engine', () => {
  const sampleTx: MatchableTransaction = {
    merchant: 'Target',
    description: 'Target Store #1234',
    rawDescription: 'TARGET T-1234 MINNEAPOLIS MN',
    accountId: 'acc_checking_1',
    accountName: 'Premier Checking',
    amount: -74.99, // Outflow/expense
  };

  describe('evaluateCondition()', () => {
    it('matches merchant with contains, equals, starts_with, and regex', () => {
      assert.strictEqual(
        evaluateCondition(sampleTx, { field: 'merchant', operator: 'contains', value: 'target' }),
        true
      );
      assert.strictEqual(
        evaluateCondition(sampleTx, { field: 'merchant', operator: 'equals', value: 'Target' }),
        true
      );
      assert.strictEqual(
        evaluateCondition(sampleTx, { field: 'merchant', operator: 'starts_with', value: 'tar' }),
        true
      );
      assert.strictEqual(
        evaluateCondition(sampleTx, { field: 'merchant', operator: 'regex', value: '^Tar.*t$' }),
        true
      );
      assert.strictEqual(
        evaluateCondition(sampleTx, { field: 'merchant', operator: 'contains', value: 'walmart' }),
        false
      );
    });

    it('safely handles invalid regex without throwing', () => {
      assert.strictEqual(
        evaluateCondition(sampleTx, {
          field: 'merchant',
          operator: 'regex',
          value: '[unclosed-regex',
        }),
        false
      );
    });

    it('matches bank text / rawDescription substring and pattern', () => {
      assert.strictEqual(
        evaluateCondition(sampleTx, {
          field: 'bank_text',
          operator: 'contains',
          value: 'MINNEAPOLIS',
        }),
        true
      );
      assert.strictEqual(
        evaluateCondition(sampleTx, {
          field: 'raw_description',
          operator: 'regex',
          value: 'T-\\d{4}',
        }),
        true
      );
      assert.strictEqual(
        evaluateCondition(sampleTx, { field: 'bank_text', operator: 'contains', value: 'CHICAGO' }),
        false
      );
    });

    it('matches account by id or name', () => {
      assert.strictEqual(
        evaluateCondition(sampleTx, {
          field: 'account',
          operator: 'equals',
          value: 'acc_checking_1',
        }),
        true
      );
      assert.strictEqual(
        evaluateCondition(sampleTx, {
          field: 'account',
          operator: 'equals',
          value: 'Premier Checking',
        }),
        true
      );
      assert.strictEqual(
        evaluateCondition(sampleTx, { field: 'account', operator: 'equals', value: 'Savings' }),
        false
      );
    });

    it('matches amount directions (incoming vs outgoing)', () => {
      // Outflow expense (-74.99)
      assert.strictEqual(
        evaluateCondition(sampleTx, { field: 'amount', operator: 'outgoing' }),
        true
      );
      assert.strictEqual(
        evaluateCondition(sampleTx, { field: 'amount', operator: 'incoming' }),
        false
      );

      // Deposit (+2500)
      const depositTx: MatchableTransaction = { ...sampleTx, amount: 2500 };
      assert.strictEqual(
        evaluateCondition(depositTx, { field: 'amount', operator: 'incoming' }),
        true
      );
      assert.strictEqual(
        evaluateCondition(depositTx, { field: 'amount', operator: 'outgoing' }),
        false
      );
    });

    it('matches amount comparisons and ranges', () => {
      // Outflow: $74.99 (stored as -74.99)
      // When comparing outgoing amounts against positive values: |amount| > 50
      assert.strictEqual(
        evaluateCondition(sampleTx, {
          field: 'amount',
          operator: 'gt',
          value: 50,
          direction: 'outgoing',
        }),
        true
      );
      assert.strictEqual(
        evaluateCondition(sampleTx, {
          field: 'amount',
          operator: 'lt',
          value: 50,
          direction: 'outgoing',
        }),
        false
      );
      assert.strictEqual(
        evaluateCondition(sampleTx, {
          field: 'amount',
          operator: 'between',
          value: [50, 100],
          direction: 'outgoing',
        }),
        true
      );
      assert.strictEqual(
        evaluateCondition(sampleTx, {
          field: 'amount',
          operator: 'between',
          value: [100, 200],
          direction: 'outgoing',
        }),
        false
      );
    });
  });

  describe('matchesRule() (Conjunction vs Disjunction)', () => {
    it('evaluates matchType: ALL (requires all conditions to match)', () => {
      const allRule: EvaluatableRule = {
        id: 'rule_target_checking',
        matchType: 'ALL',
        conditions: [
          { field: 'merchant', operator: 'contains', value: 'target' },
          { field: 'account', operator: 'equals', value: 'acc_checking_1' },
          { field: 'amount', operator: 'gt', value: 50, direction: 'outgoing' },
        ],
        action: { type: 'SET_CATEGORY', targetCategory: 'Groceries' },
      };

      assert.strictEqual(matchesRule(sampleTx, allRule), true);

      // If one condition fails:
      const failingRule: EvaluatableRule = {
        ...allRule,
        conditions: [
          ...allRule.conditions,
          { field: 'amount', operator: 'gt', value: 100, direction: 'outgoing' },
        ],
      };
      assert.strictEqual(matchesRule(sampleTx, failingRule), false);
    });

    it('evaluates matchType: ANY (matches if any condition matches)', () => {
      const anyRule: EvaluatableRule = {
        id: 'rule_any',
        matchType: 'ANY',
        conditions: [
          { field: 'merchant', operator: 'contains', value: 'walmart' }, // fails
          { field: 'bank_text', operator: 'contains', value: 'MINNEAPOLIS' }, // matches
        ],
        action: { type: 'SET_CATEGORY', targetCategory: 'Shopping' },
      };

      assert.strictEqual(matchesRule(sampleTx, anyRule), true);
    });
  });

  describe('evaluateRules() (Priority Ordering)', () => {
    it('evaluates rules in strict priority order (first match wins)', () => {
      const rules: EvaluatableRule[] = [
        {
          id: 'rule_lower_priority',
          priority: 10,
          matchType: 'ALL',
          conditions: [{ field: 'merchant', operator: 'contains', value: 'target' }],
          action: { type: 'SET_CATEGORY', targetCategory: 'Shopping' },
        },
        {
          id: 'rule_highest_priority',
          priority: 1,
          matchType: 'ALL',
          conditions: [{ field: 'merchant', operator: 'contains', value: 'target' }],
          action: { type: 'SET_CATEGORY', targetCategory: 'Groceries' },
        },
      ];

      const result = evaluateRules(sampleTx, rules);
      assert.ok(result);
      assert.strictEqual(result.matchedRule.id, 'rule_highest_priority');
      assert.strictEqual(result.action.targetCategory, 'Groceries');
    });

    it('returns null if no rules match', () => {
      const rules: EvaluatableRule[] = [
        {
          id: 'rule_costco',
          priority: 1,
          conditions: [{ field: 'merchant', operator: 'contains', value: 'costco' }],
          action: { type: 'SET_CATEGORY', targetCategory: 'Groceries' },
        },
      ];
      assert.strictEqual(evaluateRules(sampleTx, rules), null);
    });

    it('supports alert actions cleanly without category coupling', () => {
      const alertRule: EvaluatableRule = {
        id: 'alert_large_outflow',
        priority: 1,
        conditions: [{ field: 'amount', operator: 'gt', value: 50, direction: 'outgoing' }],
        action: {
          type: 'NOTIFY_ALERT',
          channel: 'push',
          title: 'High spending alert',
        },
      };

      const result = evaluateRules(sampleTx, [alertRule]);
      assert.ok(result);
      assert.strictEqual(result.action.type, 'NOTIFY_ALERT');
      assert.strictEqual(result.action.title, 'High spending alert');
    });
  });

  describe('categorizeTransaction() Integration Waterfall', () => {
    it('prioritizes user rules ahead of Plaid and default repo rules', () => {
      // By default, Amazon -> Shopping in repo rules
      const userAmazonRule: EvaluatableRule = {
        id: 'user_amazon_work',
        priority: 1,
        conditions: [{ field: 'merchant', operator: 'contains', value: 'amazon' }],
        action: { type: 'SET_CATEGORY', targetCategory: 'Bills & Utilities' },
      };

      const result = categorizeTransaction({
        rawDescription: 'AMZN Mktp US*2K9X1AB',
        plaidMerchantName: 'Amazon',
        plaidCategory: 'GENERAL_MERCHANDISE',
        amount: -35.0,
        userRules: [userAmazonRule],
      });

      assert.strictEqual(result.category, 'Bills & Utilities');
      assert.strictEqual(result.categorySource, 'rule');
      assert.strictEqual(result.matchedRuleId, 'user_amazon_work');
    });

    it('falls back to repo rules and Plaid when user rules do not match', () => {
      const unmatchedRule: EvaluatableRule = {
        id: 'user_unrelated',
        priority: 1,
        conditions: [{ field: 'merchant', operator: 'contains', value: 'netflix' }],
        action: { type: 'SET_CATEGORY', targetCategory: 'Entertainment' },
      };

      // Whole Foods -> Groceries in repo rules
      const result = categorizeTransaction({
        rawDescription: 'WHOLEFDS #10234',
        plaidMerchantName: 'Whole Foods Market',
        plaidCategory: 'FOOD_AND_DRINK',
        amount: -45.0,
        userRules: [unmatchedRule],
      });

      assert.strictEqual(result.category, 'Groceries');
      assert.strictEqual(result.categorySource, 'rule');
      assert.strictEqual(result.matchedRuleId, 'whole-foods-groceries');
    });
  });
});
