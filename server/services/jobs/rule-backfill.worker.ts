import { Op } from 'sequelize';
import db = require('../../models');
import eventBus = require('../events/eventBus.service');
import posthogErrors = require('../infrastructure/posthog-errors.service');
import { matchesRule } from '../rules/matcher';
import budgetAlerts = require('../budgets/budget-alerts');

// ============================================================================
// RABBITMQ RULE BACKFILL WORKER
// Subscribes `budget_app.rule_backfills` to `rule.backfill.requested`.
// Applies user rules retroactively to past transactions in batches.
// Protects manual edits (`category_source === 'user'`) by default.
// Emits `rule.backfill.completed` when the backfill run finishes.
// ============================================================================

const RULE_BACKFILL_QUEUE_NAME = 'budget_app.rule_backfills';
const BATCH_SIZE = 500;

export interface BackfillOptions {
  overwriteManual?: boolean;
}

export interface BackfillResult {
  userId: string;
  ruleId: string;
  status: 'completed' | 'rule_not_found';
  updatedCount: number;
  scannedCount: number;
}

/**
 * Enqueue a coarse-grained backfill job onto RabbitMQ.
 */
export async function enqueueRuleBackfill(
  userId: string,
  ruleId: string,
  options: BackfillOptions = {}
): Promise<any> {
  return await eventBus.publishEvent(eventBus.DomainEvents.RULE_BACKFILL_REQUESTED, {
    userId,
    ruleId,
    overwriteManual: Boolean(options.overwriteManual),
    requestedAt: new Date().toISOString(),
  });
}

/**
 * Core backfill execution logic: evaluates past transactions in batches and updates
 * matching rows while protecting manual edits unless overwriteManual is explicitly set.
 */
export async function applyRuleToPastTransactions(
  userId: string,
  ruleId: string,
  options: BackfillOptions = {}
): Promise<BackfillResult> {
  const ruleRecord = await db.Rule.findOne({
    where: { id: ruleId, userId },
  });

  if (!ruleRecord) {
    return {
      userId,
      ruleId,
      status: 'rule_not_found',
      updatedCount: 0,
      scannedCount: 0,
    };
  }

  const rule = ruleRecord.toJSON ? ruleRecord.toJSON() : ruleRecord;
  const targetCategory = rule.action?.targetCategory;
  if (!targetCategory) {
    return {
      userId,
      ruleId,
      status: 'rule_not_found',
      updatedCount: 0,
      scannedCount: 0,
    };
  }

  // Protect manual edits unless caller explicitly set overwriteManual: true
  const whereClause: any = { userId };
  if (!options.overwriteManual) {
    whereClause.categorySource = { [Op.ne]: 'user' };
  }

  let offset = 0;
  let hasMore = true;
  let updatedCount = 0;
  let scannedCount = 0;

  while (hasMore) {
    const transactions = await db.Transaction.findAll({
      where: whereClause,
      order: [['id', 'ASC']],
      limit: BATCH_SIZE,
      offset,
    });

    if (transactions.length === 0) {
      break;
    }

    scannedCount += transactions.length;
    offset += transactions.length;

    const matchingTxnIds: string[] = [];

    for (const txn of transactions) {
      const matchable = {
        merchant: txn.plaidMerchantName || txn.description,
        description: txn.description,
        rawDescription: txn.rawDescription,
        accountId: txn.accountId,
        accountName: txn.accountName,
        amount: Number(txn.amount) || 0,
      };

      if (matchesRule(matchable, rule)) {
        matchingTxnIds.push(txn.id);
      }
    }

    if (matchingTxnIds.length > 0) {
      await db.Transaction.update(
        {
          category: targetCategory,
          categorySource: 'rule',
          matchedRuleId: rule.id,
        },
        {
          where: {
            id: { [Op.in]: matchingTxnIds },
          },
        }
      );
      updatedCount += matchingTxnIds.length;
    }

    if (transactions.length < BATCH_SIZE) {
      hasMore = false;
    }
  }

  // Bulk re-categorization can cross a budget threshold for any affected category
  if (updatedCount > 0) {
    await budgetAlerts.evaluateBudgetThresholdsSafely(userId, {
      action: 'rule.backfill',
      ruleId,
    });
  }

  // Emit completion domain event
  try {
    await eventBus.publishEvent(eventBus.DomainEvents.RULE_BACKFILL_COMPLETED, {
      userId,
      ruleId,
      updatedCount,
      scannedCount,
      completedAt: new Date().toISOString(),
    });
  } catch (err) {
    posthogErrors.captureException(err, {
      service: 'rule-backfill.worker',
      action: 'publishRuleBackfillCompleted',
      userId,
      ruleId,
    });
  }

  return {
    userId,
    ruleId,
    status: 'completed',
    updatedCount,
    scannedCount,
  };
}

/**
 * Handle a consumed domain event envelope.
 */
export async function handleRuleBackfillEvent(envelope: any): Promise<BackfillResult | null> {
  const payload = envelope?.payload || {};
  const { userId, ruleId, overwriteManual } = payload;

  if (!userId || !ruleId) {
    return null;
  }

  return await applyRuleToPastTransactions(userId, ruleId, { overwriteManual });
}

/**
 * Starts the active RabbitMQ consumer for rule backfills.
 */
export async function startRuleBackfillConsumer(): Promise<any> {
  return await eventBus.subscribeToEvents(
    RULE_BACKFILL_QUEUE_NAME,
    [eventBus.DomainEvents.RULE_BACKFILL_REQUESTED],
    async (envelope) => {
      await handleRuleBackfillEvent(envelope);
    },
    { prefetch: 2 }
  );
}

export default {
  RULE_BACKFILL_QUEUE_NAME,
  enqueueRuleBackfill,
  applyRuleToPastTransactions,
  handleRuleBackfillEvent,
  startRuleBackfillConsumer,
};
