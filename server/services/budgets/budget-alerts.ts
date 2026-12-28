import crypto = require('crypto');
import { QueryTypes } from 'sequelize';
import db = require('../../models');
import eventBus = require('../events/eventBus.service');
import outboxRelay = require('../events/outbox.relay');
import posthogErrors = require('../infrastructure/posthog-errors.service');
import { getMonthlyBudget } from './budget.service';
import { getCurrentDateInTimeZone, toCents, toYearMonth } from './budget.calculator';

// ============================================================================
// BUDGET THRESHOLD ALERTS
// Evaluates the current calendar month's per-category budget consumption and,
// for each (category, threshold) newly reached, claims a row in the durable
// `budget_alert_events` ledger and writes a `budget.threshold_crossed` row to
// the transactional outbox in the SAME Postgres transaction.
//
// Idempotency contract: the unique index on
// (user_id, category, month, threshold) plus `ON CONFLICT DO NOTHING RETURNING`
// means only the first evaluation in a month can produce an alert. Repeated or
// concurrent syncs, transaction edits, and rule backfills are therefore safe
// to call this evaluator unconditionally.
// ============================================================================

export const BUDGET_ALERT_THRESHOLDS = [80, 100] as const;
export type BudgetAlertThreshold = (typeof BUDGET_ALERT_THRESHOLDS)[number];

const ALERTABLE_THRESHOLDS: readonly number[] = BUDGET_ALERT_THRESHOLDS;
const PERCENT_PRECISION = 100; // two decimal places on percentUsed

export interface CrossedThreshold {
  threshold: number;
  percentUsed: number;
}

export interface BudgetAlertRecord extends CrossedThreshold {
  category: string;
  netSpent: number;
  totalAvailable: number;
}

export interface BudgetAlertEvaluationResult {
  userId: string;
  /** Target month, as YYYY-MM-01 */
  month: string;
  /** Budgeted categories considered in the target month */
  evaluatedCategories: number;
  /** Alerts newly claimed (and therefore emitted) by this evaluation */
  alerts: BudgetAlertRecord[];
}

/**
 * Pure helper: which thresholds a category has reached this month.
 *
 * A category alerts only when it has a positive amount available for the month
 * (`target + carryOver`). Consuming a $0 budget is not a meaningful "80%", and
 * dividing by zero would be nonsense. Negative or zero net spend never alerts.
 */
export function computeCrossedThresholds(
  netSpent: number,
  totalAvailable: number
): CrossedThreshold[] {
  const availableCents = toCents(totalAvailable);
  if (availableCents <= 0) {
    return [];
  }

  const spentCents = toCents(netSpent);
  if (spentCents <= 0) {
    return [];
  }

  const percentUsedRaw = (spentCents / availableCents) * 100;
  const percentUsed = Math.round(percentUsedRaw * PERCENT_PRECISION) / PERCENT_PRECISION;

  return ALERTABLE_THRESHOLDS.filter((threshold) => percentUsedRaw >= threshold).map(
    (threshold) => ({ threshold, percentUsed })
  );
}

/**
 * Claims a threshold in the durable ledger. Returns `true` only for the caller that
 * actually inserted the row, so duplicate evaluations cannot double-alert.
 */
async function claimThreshold(
  transaction: any,
  input: {
    userId: string;
    category: string;
    month: string;
    threshold: number;
    netSpent: number;
    totalAvailable: number;
  }
): Promise<boolean> {
  const id = crypto.randomUUID();

  const inserted = (await db.sequelize.query(
    `
    INSERT INTO "budget_alert_events"
      ("id", "user_id", "category", "month", "threshold", "net_spent", "total_available", "created_at", "updated_at")
    VALUES
      (:id, :userId, :category, :month, :threshold, :netSpent, :totalAvailable, NOW(), NOW())
    ON CONFLICT ("user_id", "category", "month", "threshold") DO NOTHING
    RETURNING "id"
    `,
    {
      replacements: {
        id,
        userId: input.userId,
        category: input.category,
        month: input.month,
        threshold: input.threshold,
        netSpent: input.netSpent,
        totalAvailable: input.totalAvailable,
      },
      type: QueryTypes.SELECT,
      transaction,
    }
  )) as unknown as Array<{ id: string }>;

  return inserted.length > 0;
}

/**
 * Evaluates the current month's budgets for a user and emits at most one alert per
 * (category, threshold) per month. Safe to call on every sync, transaction edit, or
 * rule backfill — never throws, and never double-alerts.
 */
export async function evaluateBudgetThresholds(
  userId: string,
  options: { now?: Date; timeZone?: string } = {}
): Promise<BudgetAlertEvaluationResult> {
  const now = options.now ?? new Date();
  const today = getCurrentDateInTimeZone(options.timeZone, now);
  const monthKey = today.monthKey;

  const empty: BudgetAlertEvaluationResult = {
    userId,
    month: monthKey,
    evaluatedCategories: 0,
    alerts: [],
  };

  if (!userId) {
    return empty;
  }

  const snapshot = await getMonthlyBudget(userId, monthKey, {
    now,
    timeZone: options.timeZone,
  });

  // Candidate alerts: thresholds reached by each budgeted category this month
  const candidates: Array<BudgetAlertRecord & { month: string }> = [];
  for (const category of snapshot.categories) {
    const totalAvailable = category.target + category.carryOver;
    for (const crossed of computeCrossedThresholds(category.netSpent, totalAvailable)) {
      candidates.push({
        category: category.category,
        threshold: crossed.threshold,
        percentUsed: crossed.percentUsed,
        netSpent: category.netSpent,
        totalAvailable,
        month: monthKey,
      });
    }
  }

  if (candidates.length === 0) {
    return { ...empty, evaluatedCategories: snapshot.categories.length };
  }

  const claimed = await db.sequelize.transaction(async (transaction) => {
    const newlyClaimed: BudgetAlertRecord[] = [];

    for (const candidate of candidates) {
      const isFirstCrossing = await claimThreshold(transaction, {
        userId,
        category: candidate.category,
        month: candidate.month,
        threshold: candidate.threshold,
        netSpent: candidate.netSpent,
        totalAvailable: candidate.totalAvailable,
      });

      if (!isFirstCrossing) {
        continue;
      }

      newlyClaimed.push({
        category: candidate.category,
        threshold: candidate.threshold,
        percentUsed: candidate.percentUsed,
        netSpent: candidate.netSpent,
        totalAvailable: candidate.totalAvailable,
      });
    }

    if (newlyClaimed.length > 0) {
      const alertedAt = new Date().toISOString();
      await db.OutboxEvent.bulkCreate(
        newlyClaimed.map((alert) => ({
          eventType: eventBus.DomainEvents.BUDGET_THRESHOLD_CROSSED,
          payload: {
            userId,
            category: alert.category,
            month: toYearMonth(monthKey),
            threshold: alert.threshold,
            percentUsed: alert.percentUsed,
            netSpent: alert.netSpent,
            totalAvailable: alert.totalAvailable,
            alertedAt,
          },
        })),
        { transaction }
      );
    }

    return newlyClaimed;
  });

  // Nudge the outbox relay so delivery does not wait for the next poll interval
  if (claimed.length > 0) {
    outboxRelay.nudgeOutboxRelay();
  }

  return {
    userId,
    month: monthKey,
    evaluatedCategories: snapshot.categories.length,
    alerts: claimed,
  };
}

/**
 * Non-fatal wrapper for call sites (sync, transaction edit, rule backfill) where a
 * budget-alert failure must never fail the primary operation.
 */
export async function evaluateBudgetThresholdsSafely(
  userId: string,
  context: Record<string, any> = {},
  options: { now?: Date; timeZone?: string } = {}
): Promise<BudgetAlertEvaluationResult | null> {
  try {
    return await evaluateBudgetThresholds(userId, options);
  } catch (err) {
    posthogErrors.captureException(err, {
      service: 'budget-alerts',
      action: 'evaluateBudgetThresholds',
      userId,
      ...context,
    });
    return null;
  }
}

export default {
  BUDGET_ALERT_THRESHOLDS,
  computeCrossedThresholds,
  evaluateBudgetThresholds,
  evaluateBudgetThresholdsSafely,
};
