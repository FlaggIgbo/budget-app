# [ADR-0009] Monthly Category Budgets, Leftovers-Only Rollover, and Net Spend Accounting

## Metadata

- **Status**: Accepted
- **Date**: 2026-12-26
- **Related PRs**: PR #41 (`feat/budgets-1-schema`), PR #43 (`feat/budgets-2-calculator`), PR #44 (`feat/budgets-3-service-and-totals`), PR #42 (`feat/budgets-4-api`), PR #45 (`feat/budgets-5-client-service`), PR #46 (`feat/budgets-6-client-ui`)
- **Deciders**: Engineering Team
- **Consulted**: Backend, Frontend
- **Informed**: Engineering Team

---

## Context & Problem Statement

Part 3 of the **Budgets and Rules Engine** specification introduced monthly category budgets, rollover carry-over, and a daily spending pace ("Safe to Spend Today"). Three financial accounting edge cases had to be solved consistently across both the new Budgets feature and existing Dashboard totals:

1. **Transfers inflating spending:** Internal transfers and credit card payments (`Transfer`, `LOAN_PAYMENTS_CREDIT_CARD_PAYMENT`) were counted as expenses if treated purely by negative amount sign.
2. **Refunds counted as income:** Returns/refunds (positive amounts on spending categories) previously inflated income or were ignored instead of reducing category spending.
3. **Historical integrity of rollovers:** Editing a recurring monthly budget target (e.g., increasing Groceries from `$450` to `$600` in March) must not retroactively alter January/February targets and corrupt past rollover carry-over math.

## Decision Drivers

- Keep budget math pure, deterministic, and immune to floating-point rounding drift.
- Ensure editing or deleting a recurring budget default only affects current and future months while preserving historical rollovers.
- Compute monthly spend in PostgreSQL (avoiding raw transaction scans in Node.js, per [ADR-0006](./0006-versioned-migrations-and-sql-query-optimization.md)).
- Align Dashboard income/expense/category totals with Budgets net-spend accounting (`Transfer` excluded; refunds reduce spending).

## Considered Options

- **Option 1: Single `budgets` table storing only current targets, computing rollover without historical freezing.**
  - _Pros:_ Fewer tables.
  - _Cons:_ Editing a monthly target silently rewrites past months' carry-over; cannot distinguish one-off month overrides from recurring targets.
- **Option 2: Two-table schema (`budget_defaults` + `budget_months`) with transactionally frozen history + pure integer-cents leftovers-only rollover engine.**
  - _Pros:_ Preserves immutable historical targets (`is_override = false` snapshots) on default edits/deletes; cleanly supports one-month overrides (`is_override = true`); eliminates JS floating-point drift; SQL-aggregated spend keeps reads fast.
  - _Cons:_ Requires walking months from each category's earliest active month in the calculator and running `freezePriorMonths` on default mutations.

## Decision Outcome

Chosen Option: **Option 2**, implemented across five coordinated layers:

1. **Two-Table Schema & Constraints (`00000000000003-create-budgets.ts`, `BudgetDefault.ts`, `BudgetMonth.ts`):**
   - `budget_defaults` (`user_id`, `category`, `amount`, `start_month`) stores recurring category targets and rollover start boundaries (unique on `(user_id, category)`).
   - `budget_months` (`user_id`, `category`, `month`, `amount`, `is_override`) stores both single-month overrides (`is_override = true`) and frozen historical target snapshots (`is_override = false`) (unique on `(user_id, category, month)`).
   - Enforced `amount >= 0`, `category NOT IN ('Income', 'Transfer')`, and `EXTRACT(DAY FROM month/start_month) = 1` at both PostgreSQL `CHECK` constraint and Sequelize model validation levels.
   - Mapped Plaid `LOAN_PAYMENTS_CREDIT_CARD_PAYMENT` to canonical `'Transfer'` in `categories.ts`.
2. **Historical Freeze on Default Mutations (`server/services/budgets/budget.service.ts`):**
   - `upsertBudgetDefault` and `deleteBudgetDefault` invoke `freezePriorMonths` inside a PostgreSQL transaction before modifying or deleting the default, materializing missing months prior to the current calendar month into `budget_months` (`is_override = false`) at the prior amount via `bulkCreate(..., { ignoreDuplicates: true })`.
   - `GET /api/budgets` remains purely read-only: it fetches defaults, `budget_months <= targetMonth`, and a single SQL `DATE_TRUNC('month', "date") ... GROUP BY` spend query excluding `Income` and `Transfer`.
3. **Pure Integer-Cents Rollover & Daily Pace Calculator (`server/services/budgets/budget.calculator.ts`):**
   - All arithmetic converts dollars to integer cents (`toCents` / `fromCents`).
   - Walks chronologically from `earliestMonthKey` to `targetMonthKey`:
     - `carryOver(c, m) = max(0, available(c, m - 1))` (leftovers only; overspending does not carry over).
     - `available(c, m) = target(c, m) + carryOver(c, m) - netSpent(c, m)`.
     - Negative `netSpent` (net refunds) increases `available`.
   - Unbudgeted spending in `targetMonth` is surfaced in `unbudgeted[]` and subtracted from top-level `summary.remainingBudget` (`totalBudgeted - totalNetSpent`).
   - For the current calendar month (determined via the caller's IANA `?tz=` parameter, defaulting to UTC), computes `daysLeft` (inclusive of today) and `dailyPace = remainingBudget / daysLeft` ("Safe to Spend Today"); returns `null` for past/future months.
4. **Unified Dashboard Net-Spend Accounting (`server/services/banking/bank.service.ts`, `server/seed/sandbox.ts`):**
   - Updated `getDashboardSummary` SQL `FILTER` clauses so `expenses` and `spendingByCategory` sum `-"amount"` over categories `NOT IN ('Income', 'Transfer')` (excluding transfers and subtracting refunds) while `income` sums only `category = 'Income'`.
   - Seeded default monthly budgets for the sandbox user (`+15551234567`, `dev_enr_chase` / `dev_enr_amex`) in `server/seed/sandbox.ts`.
5. **REST API & Angular UI (`budget.routes.ts`, `budget.controller.ts`, `BudgetService`, `BudgetsComponent`, `BudgetDialogComponent`, `DashboardComponent`):**
   - Exposed `GET /api/budgets`, `PUT/DELETE /api/budgets/defaults/:category`, and `PUT/DELETE /api/budgets/months/:month/:category`.
   - Added `/budgets` route (with month stepper, rollover/pace hero card, per-category progress cards, unbudgeted spending section, and edit dialog), a Budgets KPI tile on `DashboardComponent`, and replaced the mobile bottom nav bar with a top hamburger menu in `AppShellComponent`.

## Consequences

### Positive Impacts

- Budgets and Dashboard agree on every dollar: transfers never inflate spending, and refunds reduce category spending cleanly.
- Changing a budget target mid-year never corrupts historical month snapshots or carry-over calculations.
- `computeMonthlyBudgetSnapshot` is a zero-I/O pure function, making edge cases (cross-month refunds, overspend clamping, timezone month boundaries, leap years) exhaustively unit-testable.

### Negative Impacts / Trade-offs

- Per spec non-goals for v1, split transactions across multiple categories, multi-currency / shared household budgets, and AI-generated budgets/rules are deferred.
- Automatic budget push alerts were deferred here and are delivered separately by [ADR-0010](./0010-idempotent-budget-threshold-alerts.md) (80%/100% threshold alerts, once per category per month).

## Validation & Benchmarks

- [`server/test/budget-schema.test.ts`](../../server/test/budget-schema.test.ts): validates DB constraints and Sequelize validators (`Income`/`Transfer` rejection, non-negative amounts, first-of-month dates).
- [`server/test/budget-calculator.test.ts`](../../server/test/budget-calculator.test.ts): validates leftovers-only rollover, overspend clamping, cross-month refunds, unbudgeted spend subtraction, and timezone-aware `dailyPace`.
- [`server/test/budget-service.test.ts`](../../server/test/budget-service.test.ts): validates SQL spend aggregation, historical freezing on default updates/deletes, month overrides, and `getDashboardSummary` transfer/refund math.
- [`server/test/budget-api.test.ts`](../../server/test/budget-api.test.ts): validates all 5 `/api/budgets` endpoints, validation errors, and 404 responses.
- Client unit tests (`budget.service.spec.ts`, `budgets.component.spec.ts`, `dashboard.component.spec.ts`, `app-shell.component.spec.ts`), Playwright visual baselines, and E2E suite verified in PR #45 and PR #46.

## References & Related Artifacts

- [`server/migrations/00000000000003-create-budgets.ts`](../../server/migrations/00000000000003-create-budgets.ts)
- [`server/services/budgets/budget.calculator.ts`](../../server/services/budgets/budget.calculator.ts)
- [`server/services/budgets/budget.service.ts`](../../server/services/budgets/budget.service.ts)
- [`server/routes/budget.routes.ts`](../../server/routes/budget.routes.ts)
- [`client/src/app/components/budgets/budgets.component.ts`](../../client/src/app/components/budgets/budgets.component.ts)
