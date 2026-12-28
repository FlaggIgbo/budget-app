import crypto = require('crypto');
import { QueryTypes } from 'sequelize';
import db = require('../../models');
import eventBus = require('../events/eventBus.service');
import outboxRelay = require('../events/outbox.relay');
import posthogErrors = require('../infrastructure/posthog-errors.service');
import { getMonthlyBudget, resolveUserTimeZone } from './budget.service';
import { fromCents, getCurrentDateInTimeZone, toCents, toYearMonth } from './budget.calculator';
import {
  BUDGET_ALERT_THRESHOLDS,
  findBudgetAlertRuleByThreshold,
  NotificationType,
} from '../notifications/notification.types';

// ============================================================================
// BUDGET THRESHOLD ALERTS
// Evaluates the current calendar month's per-category posted budget consumption
// (in the user's local timezone when known) and, for each (category, threshold)
// newly reached, claims a row in the durable `budget_alert_events` ledger and
// writes at most one `budget.threshold_crossed` row per category (the highest
// newly crossed threshold) to the transactional outbox in the SAME transaction.
//
// Idempotency contract: the unique index on
// (user_id, category, month, threshold) plus `ON CONFLICT DO NOTHING RETURNING`
// means only the first evaluation in a month can produce an alert. Repeated or
// concurrent syncs, transaction edits, and rule backfills are therefore safe
// to call this evaluator unconditionally.
// ============================================================================

// Thresholds and their notification types live in one place so the evaluator, the
// durable ledger, and the push service can never disagree about which tier is which.
export { BUDGET_ALERT_THRESHOLDS, NotificationType };
export type BudgetAlertThreshold = (typeof BUDGET_ALERT_THRESHOLDS)[number];

const PERCENT_PRECISION = 100; // two decimal places on percentUsed

export interface CrossedThreshold {
  threshold: number;
  percentUsed: number;
}

export interface BudgetAlertRecord extends CrossedThreshold {
  category: string;
  /** Notification family for this threshold, e.g. `budget_80_percent_hit`. */
  notificationType: NotificationType;
  netSpent: number;
  totalAvailable: number;
}

export interface BudgetAlertEvaluationResult {
  userId: string;
  /** Target month, as YYYY-MM-01 */
  month: string;
  /** Budgeted categories considered in the target month */
  evaluatedCategories: number;
  /** Coalesced alerts emitted to the outbox (highest newly claimed threshold per category) */
  alerts: BudgetAlertRecord[];
  /** Every (category, threshold) newly claimed in the durable ledger during this evaluation */
  claimedThresholds: BudgetAlertRecord[];
}

/**
 * Pure helper: which thresholds a category has reached this month.
 *
 * A category alerts only when it has a positive amount available for the month
 * (`target + carryOver`). Consuming a $0 budget is not a meaningful "80%", and
 * dividing by zero would be nonsense. Negative or zero net spend never alerts.
 *
 * Uses exact integer-cents cross-multiplication (`spentCents * 100 >= availableCents * threshold`)
 * so IEEE-754 floating-point division drift never causes an off-by-ulp miss or false positive.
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

  const percentUsed =
    Math.round(((spentCents * 100) / availableCents) * PERCENT_PRECISION) / PERCENT_PRECISION;

  return BUDGET_ALERT_THRESHOLDS.filter(
    (threshold) => spentCents * 100 >= availableCents * threshold
  ).map((threshold) => ({ threshold, percentUsed }));
}

/**
 * Claims all candidate thresholds in the durable ledger in a single multi-row
 * `INSERT ... ON CONFLICT DO NOTHING RETURNING` statement. Returns the set of
 * `${category}:${threshold}` keys actually inserted by this caller.
 */
async function claimThresholds(
  transaction: unknown,
  userId: string,
  candidates: Array<BudgetAlertRecord & { month: string }>
): Promise<Set<string>> {
  if (candidates.length === 0) {
    return new Set();
  }

  const replacements: Record<string, unknown> = { userId };
  const valueTuples = candidates.map((item, idx) => {
    replacements[`id_${idx}`] = crypto.randomUUID();
    replacements[`category_${idx}`] = item.category;
    replacements[`month_${idx}`] = item.month;
    replacements[`threshold_${idx}`] = item.threshold;
    replacements[`netSpent_${idx}`] = item.netSpent;
    replacements[`totalAvailable_${idx}`] = item.totalAvailable;
    return `(:id_${idx}, :userId, :category_${idx}, :month_${idx}, :threshold_${idx}, :netSpent_${idx}, :totalAvailable_${idx}, NOW(), NOW())`;
  });

  const inserted = (await db.sequelize.query(
    `
    INSERT INTO "budget_alert_events"
      ("id", "user_id", "category", "month", "threshold", "net_spent", "total_available", "created_at", "updated_at")
    VALUES
      ${valueTuples.join(',\n      ')}
    ON CONFLICT ("user_id", "category", "month", "threshold") DO NOTHING
    RETURNING "category", "threshold"
    `,
    {
      replacements,
      type: QueryTypes.SELECT,
      transaction: transaction as any,
    }
  )) as unknown as Array<{ category: string; threshold: number | string }>;

  return new Set(inserted.map((row) => `${row.category}:${Number(row.threshold)}`));
}

/**
 * Evaluates the current month's posted budgets for a user and emits at most one alert
 * per (category, threshold) per month. When a single spend jump crosses both 80% and
 * 100% simultaneously, both thresholds are claimed in `budget_alert_events` (so a later
 * refund to 85% cannot trigger a stale 80% alert) while only the highest threshold
 * (100%) is emitted to the outbox.
 *
 * Throws on unexpected database failures; call `evaluateBudgetThresholdsSafely` from
 * user-facing or background write paths where alert failures must never abort the write.
 */
export async function evaluateBudgetThresholds(
  userId: string,
  options: { now?: Date; timeZone?: string } = {}
): Promise<BudgetAlertEvaluationResult> {
  const now = options.now ?? new Date();

  if (!userId) {
    const fallbackToday = getCurrentDateInTimeZone(options.timeZone, now);
    return {
      userId,
      month: fallbackToday.monthKey,
      evaluatedCategories: 0,
      alerts: [],
      claimedThresholds: [],
    };
  }

  const effectiveTimeZone = await resolveUserTimeZone(userId, options.timeZone);
  const today = getCurrentDateInTimeZone(effectiveTimeZone, now);
  const monthKey = today.monthKey;

  const empty: BudgetAlertEvaluationResult = {
    userId,
    month: monthKey,
    evaluatedCategories: 0,
    alerts: [],
    claimedThresholds: [],
  };

  // Exclude pending pre-authorization holds (e.g. hotel/gas holds) so temporary holds
  // do not send false-positive push alerts and permanently consume the month's ledger row.
  const snapshot = await getMonthlyBudget(userId, monthKey, {
    now,
    timeZone: effectiveTimeZone,
    excludePending: true,
    persistTimeZone: false,
  });

  // Candidate alerts: thresholds reached by each budgeted category this month
  const candidates: Array<BudgetAlertRecord & { month: string }> = [];
  for (const category of snapshot.categories) {
    const totalAvailable = fromCents(toCents(category.target) + toCents(category.carryOver));
    const netSpent = fromCents(toCents(category.netSpent));
    for (const crossed of computeCrossedThresholds(netSpent, totalAvailable)) {
      const rule = findBudgetAlertRuleByThreshold(crossed.threshold);
      if (!rule) {
        continue;
      }
      candidates.push({
        category: category.category,
        threshold: crossed.threshold,
        notificationType: rule.notificationType,
        percentUsed: crossed.percentUsed,
        netSpent,
        totalAvailable,
        month: monthKey,
      });
    }
  }

  if (candidates.length === 0) {
    return { ...empty, evaluatedCategories: snapshot.categories.length };
  }

  const { emittedAlerts, newlyClaimed } = await db.sequelize.transaction(async (transaction) => {
    const claimedKeys = await claimThresholds(transaction, userId, candidates);

    const claimedRecords: BudgetAlertRecord[] = candidates
      .filter((candidate) => claimedKeys.has(`${candidate.category}:${candidate.threshold}`))
      .map(({ month: _month, ...record }) => record);

    const highestByCategory = new Map<string, BudgetAlertRecord>();
    for (const record of claimedRecords) {
      const existing = highestByCategory.get(record.category);
      // Ranked by percent consumed, never by enum position, so inserting a new tier
      // (e.g. 50% or 90%) cannot reorder which alert wins the coalescing race.
      if (!existing || record.threshold > existing.threshold) {
        highestByCategory.set(record.category, record);
      }
    }

    const coalesced = Array.from(highestByCategory.values());

    if (coalesced.length > 0) {
      const alertedAt = new Date().toISOString();
      await db.OutboxEvent.bulkCreate(
        coalesced.map((alert) => ({
          eventType: eventBus.DomainEvents.BUDGET_THRESHOLD_CROSSED,
          payload: {
            userId,
            category: alert.category,
            month: toYearMonth(monthKey),
            // Canonical notification selector for the push service, so delivery never
            // has to re-derive the alert family from a magic number.
            notificationType: alert.notificationType,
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

    return { emittedAlerts: coalesced, newlyClaimed: claimedRecords };
  });

  // Nudge the outbox relay so delivery does not wait for the next poll interval
  if (emittedAlerts.length > 0) {
    outboxRelay.nudgeOutboxRelay();
  }

  return {
    userId,
    month: monthKey,
    evaluatedCategories: snapshot.categories.length,
    alerts: emittedAlerts,
    claimedThresholds: newlyClaimed,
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
  NotificationType,
  computeCrossedThresholds,
  evaluateBudgetThresholds,
  evaluateBudgetThresholdsSafely,
};
