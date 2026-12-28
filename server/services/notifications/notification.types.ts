// ============================================================================
// NOTIFICATION VOCABULARY
// The typed contract between notification *producers* (services that emit domain
// events, e.g. budget threshold evaluation) and the push delivery service
// (`server/push_service`), which decides *how* a notification is rendered and
// shipped.
//
// Why string values instead of ordinals (`80_percent_budget_hit = 1`)?
//   - Ordinals leak into persisted artifacts (outbox_events payloads, RabbitMQ
//     messages, PostHog traces, logs). `"notificationType": 1` is unreadable and
//     silently changes meaning if a tier is inserted ahead of it.
//   - Severity/ordering lives in `thresholdPercent`, never in enum position, so
//     a new tier (50, 90, ...) can be added without rewriting coalescing logic.
// ============================================================================

export enum NotificationType {
  BankSyncCompleted = 'bank_sync_completed',
  CheckingDepositDetected = 'checking_deposit_detected',
  PlaidItemError = 'plaid_item_error',
  Budget80PercentHit = 'budget_80_percent_hit',
  Budget100PercentHit = 'budget_100_percent_hit',
}

export type NotificationUrgency = 'normal' | 'high';

/**
 * A budget alert can be scoped to a single budgeted category (`category`) or to
 * the user's whole monthly budget (`global`). Only the per-category scope is
 * evaluated today; `global` is part of the vocabulary so adding org-wide alerts
 * later is a config row plus an evaluator, not a new enum member per percentage.
 */
export type BudgetAlertScope = 'category' | 'global';

export interface BudgetAlertRule {
  /** Notification family delivered when this rule's threshold is crossed. */
  readonly notificationType: NotificationType;
  readonly scope: BudgetAlertScope;
  /**
   * Percentage of the (target + carry-over) budget consumed that triggers the
   * rule. This — not the enum's ordinal value — is the rule's severity: rules are
   * ranked by `thresholdPercent` so `50 < 80 < 90 < 100` stays monotonic forever.
   */
  readonly thresholdPercent: number;
  readonly urgency: NotificationUrgency;
}

/**
 * Every threshold-based budget alert the product can send. Add a row to add a
 * tier; the evaluator, ledger constraint, push copy, and dedupe keys all derive
 * from here. Keep `thresholdPercent` unique per scope.
 */
export const BUDGET_ALERT_RULES: readonly BudgetAlertRule[] = [
  {
    notificationType: NotificationType.Budget80PercentHit,
    scope: 'category',
    thresholdPercent: 80,
    urgency: 'normal',
  },
  {
    notificationType: NotificationType.Budget100PercentHit,
    scope: 'category',
    thresholdPercent: 100,
    urgency: 'high',
  },
];

/** Threshold percentages for a scope, ascending (the evaluator's alert set). */
export function getBudgetAlertThresholds(scope: BudgetAlertScope = 'category'): number[] {
  return BUDGET_ALERT_RULES.filter((rule) => rule.scope === scope)
    .map((rule) => rule.thresholdPercent)
    .sort((a, b) => a - b);
}

/** Category-scope thresholds in ascending order. */
export const BUDGET_ALERT_THRESHOLDS: readonly number[] = getBudgetAlertThresholds('category');

export function findBudgetAlertRuleByThreshold(
  thresholdPercent: number,
  scope: BudgetAlertScope = 'category'
): BudgetAlertRule | undefined {
  return BUDGET_ALERT_RULES.find(
    (rule) => rule.scope === scope && rule.thresholdPercent === thresholdPercent
  );
}

export function findBudgetAlertRuleByNotificationType(
  notificationType: string
): BudgetAlertRule | undefined {
  return BUDGET_ALERT_RULES.find((rule) => rule.notificationType === notificationType);
}

export function isNotificationType(value: unknown): value is NotificationType {
  return (
    typeof value === 'string' &&
    (Object.values(NotificationType) as string[]).includes(value as string)
  );
}

/**
 * Resolve the rule governing a `budget.threshold_crossed` payload.
 *
 * `notificationType` is canonical. Payloads written before the enum existed (an
 * in-flight outbox backlog or retry queue) only carry `threshold`, so that pair
 * is still accepted as a fallback — but a payload whose `notificationType` and
 * `threshold` disagree is malformed and resolves to `undefined` rather than
 * delivering the wrong severity of alert.
 */
export function resolveBudgetAlertRule(
  payload: { notificationType?: unknown; threshold?: unknown; scope?: unknown } = {}
): BudgetAlertRule | undefined {
  const scope: BudgetAlertScope = payload.scope === 'global' ? 'global' : 'category';
  const thresholdPercent = Number(payload.threshold);

  if (isNotificationType(payload.notificationType)) {
    const rule = findBudgetAlertRuleByNotificationType(payload.notificationType);
    if (!rule || rule.scope !== scope || rule.thresholdPercent !== thresholdPercent) {
      return undefined;
    }
    return rule;
  }

  if (!Number.isFinite(thresholdPercent)) {
    return undefined;
  }
  return findBudgetAlertRuleByThreshold(thresholdPercent, scope);
}
