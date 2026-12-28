# [ADR-0010] Idempotent Monthly Budget Threshold Push Alerts

## Metadata

- **Status**: Accepted
- **Date**: 2026-12-27
- **Related PRs**: PR #55 (`feat/budget-alerts`)
- **Deciders**: Engineering Team
- **Consulted**: Backend, Reliability / SRE
- **Informed**: Engineering Team

---

## Context & Problem Statement

Part 3 of the **Budgets and Rules Engine** specification shipped monthly category budgets, rollover, progress bars, and "Safe to Spend Today" (see [ADR-0009](./0009-monthly-category-budgets-and-rollover-engine.md)). Automatic budget push alerts were explicitly deferred as a v1 non-goal, leaving the acceptance criterion unmet:

> Done when: crossing 80% of a budget sends one alert, even if sync runs twice.

Three problems had to be solved together:

1. **Where to evaluate.** Spend changes on Plaid syncs, but also when a user re-categorizes a transaction and when a rules backfill bulk-updates categories. Hooking only `sync.worker.ts` silently misses two of the three paths.
2. **Exactly-once semantics.** Budget syncs are frequent and retried; Plaid webhooks can arrive twice; the outbox relay re-publishes after broker blips. "One alert" must be a durable invariant, not a timing accident.
3. **What 80% means with rollover.** A category with a `$100` target and `$100` rolled over has `$200` to spend. Alerting on the `$100` target alone would fire a spurious 100% alert at `$100`.

## Decision Drivers

- Keep the alert invariant enforced by PostgreSQL, not by application-level checks that race.
- Reuse the existing transactional outbox and push queue rather than adding a new delivery path.
- Never let alert evaluation break the primary write (sync, edit, backfill).
- Avoid false positives from rollover and from zero-budget categories.

## Considered Options

- **Option 1: Redis `SET NX` dedupe only.**
  - _Pros:_ No new table; reuses `claimDedupeKey()` as-is.
  - _Cons:_ Not durable. A Redis flush, eviction, or fail-open path (which returns `true` by design) re-sends an alert for a threshold already alerted this month.
- **Option 2: Durable `budget_alert_events` ledger with a unique constraint, plus Redis dedupe as a delivery-layer guard.**
  - _Pros:_ Exactly-once is a database invariant; survives Redis loss; gives an auditable record of what was alerted and when; naturally scopes to the month via the `month` column.
  - _Cons:_ One extra table and migration.

## Decision Outcome

Chosen Option: **Option 2**, implemented as follows:

1. **Durable alert ledger (`migrations/00000000000004-create-budget-alert-events.ts`, `BudgetAlertEvent.ts`):**
   - `budget_alert_events` (`id`, `user_id`, `category`, `month`, `threshold`, `net_spent`, `total_available`) with a unique index on `(user_id, category, month, threshold)`.
   - `CHECK` constraints: `threshold IN (80, 100)`, non-`Income`/`Transfer` category, first-of-month `month`.
2. **Pure threshold math (`server/services/budgets/budget-alerts.ts`):**
   - `computeCrossedThresholds(netSpent, totalAvailable)` returns every threshold reached, where `totalAvailable = target + carryOver`.
   - Alerting requires a positive available amount, so zero-budget categories and net-refund months never alert.
3. **Transactional claim + outbox emission (`evaluateBudgetThresholds`):**
   - Computes the current month's snapshot with the existing `getMonthlyBudget()`, then inside a single Postgres transaction inserts each crossing with `ON CONFLICT (user_id, category, month, threshold) DO NOTHING RETURNING id`.
   - Only inserters that receive a row back write a `budget.threshold_crossed` `outbox_events` row, so the ledger and the event are atomic. `nudgeOutboxRelay()` is called after commit.
4. **Consuming, delivery, and second-layer dedupe (`push.queue.ts`):**
   - Added `DomainEvents.BUDGET_THRESHOLD_CROSSED` (`budget.threshold_crossed`) to `SUBSCRIBED_ROUTING_KEYS`.
   - Maps to a push job targeting `/budgets` with `dedupeKey = budget:${category}:${month}:${threshold}` and `dedupeTtlSeconds` = seconds remaining in the month, so the Redis key expires exactly when the ledger period rolls over.
5. **Re-evaluation on every spend-mutating path:**
   - `queue.service.ts` (after a sync completes), `bank.service.ts` (`updateTransaction` when the category actually changes), and `rule-backfill.worker.ts` (after a backfill updates rows).
   - All three use `evaluateBudgetThresholdsSafely()`, which captures errors to PostHog and returns `null` so alerts can never fail a sync, an edit, or a backfill.

## Consequences

### Positive Impacts

- The acceptance criterion holds by construction: repeated or concurrent syncs cannot produce a second alert for the same `(category, month, threshold)`, because the second insert conflicts and returns no row.
- Alert state is durable and auditable; a Redis flush cannot re-send a month's alerts.
- Category re-edits and rule backfills alert correctly, not just syncs.
- Rollover-aware percentages prevent spurious 100% alerts when carry-over exists.

### Negative Impacts / Trade-offs

- Alerts are evaluated on spend _crossings_, not continuously: if a user refunds past a threshold and re-crosses it within the same month, no second alert is sent. This is intentional ("one alert per threshold per month").
- A category budget lowered mid-month can be immediately past 100% without having "crossed" it via spend; the next evaluation alerts once, which is desirable but worth noting.
- Alert thresholds (`80`, `100`) are a fixed constant; user-configurable thresholds are not supported.

## Validation & Benchmarks

- [`server/test/budget-alerts.test.ts`](../../server/test/budget-alerts.test.ts):
  - Threshold math at 79.99% / 80% / 100% / 120%, zero-available and negative-net-spend cases, and rollover-aware denominators.
  - **Acceptance test:** evaluating twice yields one outbox event and one ledger row.
  - 80% and 100% emitted together on a single jump past budget.
  - Ledger rolls over into a new month.
  - Push mapping (`/budgets`, month-scoped `dedupeKey`, urgency) and duplicate-event delivery collapsing to one send over the mock AMQP broker.
- Full server suite: 142 tests passing, including existing budget, sync, push, and rules suites (no regressions).

## References & Related Artifacts

- [`server/services/budgets/budget-alerts.ts`](../../server/services/budgets/budget-alerts.ts)
- [`server/migrations/00000000000004-create-budget-alert-events.ts`](../../server/migrations/00000000000004-create-budget-alert-events.ts)
- [`server/models/BudgetAlertEvent.ts`](../../server/models/BudgetAlertEvent.ts)
- [`server/push_service/push.queue.ts`](../../server/push_service/push.queue.ts)
- [`server/services/events/outbox.relay.ts`](../../server/services/events/outbox.relay.ts)
- [ADR-0003](./0003-sync-idempotency-and-transactional-outbox.md), [ADR-0009](./0009-monthly-category-budgets-and-rollover-engine.md)
