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

Five problems had to be solved together:

1. **Where to evaluate.** Spend changes on background RabbitMQ syncs, direct manual HTTP syncs (`POST /api/bank/transactions/sync` and `GET /api/bank/enrollments/:enrollmentId/accounts`), manual transaction category edits, and retroactive rule backfills. Hooking only the background queue worker silently misses manual UI syncs, edits, and backfills.
2. **Exactly-once semantics.** Budget syncs are frequent and retried; Plaid webhooks can arrive twice; the outbox relay re-publishes after broker blips. "One alert" must be a durable invariant, not a timing accident.
3. **What 80% means with rollover and pending holds.** A category with a `$100` target and `$100` rolled over has `$200` to spend. Alerting on the `$100` target alone would fire a spurious 100% alert at `$100`. Likewise, temporary `pending = true` pre-authorization holds (hotels, gas pumps) should not fire premature alerts and permanently consume the month's alert slot before settling.
4. **Single-jump crossings (e.g., 60% → 120%).** A single large purchase that jumps past both 80% and 100% must record both crossings in the ledger (so a later partial refund to 85% does not trigger a stale 80% alert) without spamming two simultaneous, contradictory push banners.
5. **Local month boundaries.** Evaluating month keys purely in UTC causes spend on the final evening of the month in US timezones (e.g., Dec 31 7:00 PM CST = Jan 1 01:00 UTC) to evaluate January instead of December.

## Decision Drivers

- Keep the alert invariant enforced by PostgreSQL, not by application-level checks that race.
- Reuse the existing transactional outbox and push queue rather than adding a new delivery path.
- Never let alert evaluation break the primary write (sync, edit, backfill).
- Avoid false positives from rollover, zero-budget categories, unposted pre-authorization holds, and single-jump multi-threshold crossings.

## Considered Options

- **Option 1: Redis `SET NX` dedupe only.**
  - _Pros:_ No new table; reuses `claimDedupeKey()` as-is.
  - _Cons:_ Not durable. A Redis flush, eviction, or fail-open path (which returns `true` by design) re-sends an alert for a threshold already alerted this month.
- **Option 2: Durable `budget_alert_events` ledger with a unique constraint, single-jump outbox coalescing, posted-only spend evaluation, user timezone persistence, and Redis dedupe as a delivery-layer guard.**
  - _Pros:_ Exactly-once is a database invariant; survives Redis loss; auditable record of what was alerted and when; naturally scopes to the user's local calendar month.
  - _Cons:_ Extra ledger table and nullable `users.time_zone` column.

## Decision Outcome

Chosen Option: **Option 2**, implemented as follows:

1. **Durable alert ledger & user timezone column (`00000000000004-create-budget-alert-events.ts`, `00000000000005-add-user-time-zone.ts`, `BudgetAlertEvent.ts`, `User.ts`):**
   - `budget_alert_events` (`id`, `user_id`, `category`, `month`, `threshold`, `net_spent`, `total_available`) with a unique index on `(user_id, category, month, threshold)`.
   - `CHECK` constraints: `threshold IN (80, 100)`, non-`Income`/`Transfer` category, first-of-month `month`.
   - `users.time_zone` (`VARCHAR(64)`, nullable) opportunistically remembers valid IANA `?tz=` parameters sent by the client so background workers evaluate month boundaries in the user's local timezone.
2. **Exact integer-cents threshold math (`server/services/budgets/budget-alerts.ts`):**
   - `computeCrossedThresholds(netSpent, totalAvailable)` compares `spentCents * 100 >= availableCents * threshold` and computes `totalAvailable = fromCents(toCents(target) + toCents(carryOver))` so IEEE-754 float drift never affects boundaries or JSONB payloads.
   - Alerting requires a positive available amount and posted (`pending = false`) net spend (`excludePending: true` on `getMonthlyBudget`, while `/budgets` UI and Dashboard still display live pending spend).
3. **Batched transactional claim + coalesced outbox emission (`evaluateBudgetThresholds`):**
   - Inside a single Postgres transaction, claims all reached `(category, threshold)` pairs in one multi-row `INSERT ... ON CONFLICT (user_id, category, month, threshold) DO NOTHING RETURNING category, threshold`.
   - Coalesces newly claimed rows per category to the **highest** threshold (`Math.max`) before writing `budget.threshold_crossed` rows to `outbox_events`. On a single jump from 60% → 120%, both `80` and `100` are claimed in the ledger, while only `100` is emitted as a push notification. `nudgeOutboxRelay()` is called after commit.
4. **Consuming, banner coalescing, and second-layer dedupe (`push.queue.ts`):**
   - Subscribes to `DomainEvents.BUDGET_THRESHOLD_CROSSED` (`budget.threshold_crossed`).
   - Maps to a push job targeting `/budgets` with accurate percentage titles (`<Category> budget at <floor(percentUsed)>%` or `You've used your <Category> budget`), a threshold-less `notification.tag` (`budget-alert-<slug>-<month>`) so a 100% alert upgrades an unread 80% device banner, and a threshold-scoped Redis `dedupeKey` (`budget:${category}:${month}:${threshold}`) with TTL covering month-end across all west-of-UTC timezones (`+12h`).
5. **Re-evaluation on every spend-mutating path:**
   - `bank.service.ts` (`syncUserTransactions` for `POST /api/bank/transactions/sync`, `getAccountsForEnrollment` for `GET /api/bank/enrollments/:enrollmentId/accounts`, and `updateTransaction` when a posted transaction's category changes), `queue.service.ts` (background RabbitMQ syncs), and `rule-backfill.worker.ts` (after a rule backfill updates rows).
   - All call sites invoke `evaluateBudgetThresholdsSafely()`, capturing exceptions to PostHog and returning `null` so alerts can never fail a sync, an edit, or a backfill.

6. **Typed notification vocabulary (`server/services/notifications/notification.types.ts`):**
   - Alert families are a string enum — `NotificationType.Budget80PercentHit = 'budget_80_percent_hit'`, `NotificationType.Budget100PercentHit = 'budget_100_percent_hit'`, plus the existing bank/plaid families — rather than magic `80`/`100` literals that doubled as arithmetic inputs and implicit type selectors (`threshold >= 100`).
   - `BUDGET_ALERT_RULES` is the single source of truth pairing a `notificationType`, a `scope` (`category` today, `global` reserved for whole-month alerts), a `thresholdPercent`, and an `urgency`. The evaluator's alert set, the ledger's supported values, push copy, urgency, and Redis dedupe keys all derive from it.
   - **Severity is `thresholdPercent`, never enum position.** String values keep `outbox_events` payloads, RabbitMQ messages, and PostHog traces readable, and inserting a new tier (50, 90, …) cannot silently reorder "highest crossed threshold wins" coalescing the way ordinals (`= 1`, `= 2`) would.
   - `budget.threshold_crossed` payloads now carry `notificationType`; the push service resolves copy via an exhaustive `switch` on that type. Payloads written before the enum (in-flight outbox backlogs, retried jobs) still resolve by `threshold`, while a payload whose `notificationType` disagrees with its `threshold` is dropped instead of delivering the wrong severity.

## Consequences

### Positive Impacts

- The acceptance criterion holds by construction across concurrent and repeated syncs (both manual UI syncs and background queue syncs).
- Alert state is durable and auditable; a Redis flush cannot re-send a month's alerts.
- Single jumps past 100% send a single coherent `"You've used your <Category> budget"` notification instead of stacking contradictory 80% and 100% banners.
- Temporary `pending = true` pre-authorization holds cannot trigger false-positive push alerts or burn the month's ledger row before posting.
- Month-end evening spend in US timezones evaluates against the user's local month rather than prematurely rolling into UTC's next month.

### Negative Impacts / Trade-offs

- Alerts are evaluated on spend _crossings_, not continuously: if a user refunds past a threshold and re-crosses it within the same month, no second alert is sent. This is intentional ("one alert per threshold per month").
- Lowering a category budget mid-month alerts once on the next sync/spend evaluation rather than buzzing the user's phone while they are actively editing `/budgets`.
- Alert thresholds (`80`, `100`) are declared in `BUDGET_ALERT_RULES`; user-configurable thresholds are not supported.
- Adding a tier requires a rule row, push copy for the new `NotificationType`, and a migration widening the `budget_alert_events` `threshold` `CHECK` constraint.

## Validation & Benchmarks

- [`server/test/budget-alerts.test.ts`](../../server/test/budget-alerts.test.ts):
  - Threshold math at 79.99% / 80% / 100% / 120%, zero-available, negative net spend, rollover denominators, and IEEE-754 float-drift edge cases (`100.10 + 200.20`).
  - **Acceptance & concurrency test:** concurrent `Promise.all` evaluations + repeated evaluation yield one outbox event and one ledger row.
  - Single-jump 0% → 120% coalescing (claims both 80 and 100 in ledger, emits one 100% outbox event, and blocks late 80% alert after partial refund) as well as sequential 80% → 100% progression.
  - Pending pre-authorization hold (`pending = true`) ignored until posted (`pending = false`).
  - Ledger month rollover re-alerting in month `N+1` and `America/Chicago` Dec 31 evening timezone boundary handling.
  - Integration tests across `bankService.syncUserTransactions`, `queueService.handleSyncEvent`, `bankService.updateTransaction`, `ruleBackfillWorker.applyRuleToPastTransactions`, and `evaluateBudgetThresholdsSafely`.
  - Push mapping (accurate `%` title, banner-upgrading `tag`, threshold-scoped `dedupeKey`, urgency) and duplicate-event delivery collapsing to one send while allowing 100% upgrades.
  - Notification catalog + typed delivery: thresholds derived ascending from `BUDGET_ALERT_RULES`, threshold→`NotificationType` mapping, copy selected by type, and type/threshold disagreement or foreign types dropped.

## References & Related Artifacts

- [`server/services/budgets/budget-alerts.ts`](../../server/services/budgets/budget-alerts.ts)
- [`server/services/notifications/notification.types.ts`](../../server/services/notifications/notification.types.ts)
- [`server/migrations/00000000000004-create-budget-alert-events.ts`](../../server/migrations/00000000000004-create-budget-alert-events.ts)
- [`server/migrations/00000000000005-add-user-time-zone.ts`](../../server/migrations/00000000000005-add-user-time-zone.ts)
- [`server/models/BudgetAlertEvent.ts`](../../server/models/BudgetAlertEvent.ts)
- [`server/push_service/push.queue.ts`](../../server/push_service/push.queue.ts)
- [`server/services/events/outbox.relay.ts`](../../server/services/events/outbox.relay.ts)
- [ADR-0003](./0003-sync-idempotency-and-transactional-outbox.md), [ADR-0009](./0009-monthly-category-budgets-and-rollover-engine.md)
