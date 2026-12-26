# [ADR-0006] Versioned Database Migrations and SQL Query Optimization

## Metadata

- **Status**: Accepted
- **Date**: 2026-12-25
- **Related PRs**: PR #30 (`migration-infra`), PR #31 (`db-optimizations`), PR #32 (`dashboard-sql`), PR #33 (`perf-after`)
- **Deciders**: Engineering Team
- **Consulted**: Backend, SRE
- **Informed**: Engineering Team

---

## Context & Problem Statement

Before PR #30, Budget App relied on ad-hoc `db.sequelize.sync()` calls for schema management, stored `transactions.date` as `VARCHAR(10)`, maintained separate single-column indexes on `user_id` and `date`, and fetched full user transaction histories into Node.js memory for both `GET /api/bank/transactions` and `GET /api/bank/dashboard-summary`.

Under `k6` load testing against 5,023 transactions (`PR #29`), this caused:

1. **Unbounded payload & memory pressure:** `GET /api/bank/transactions?limit=50` ignored `limit`/`cursor` and returned ~1.4 MB per response (`459.8ms` P95).
2. **In-memory aggregation bottleneck:** `getDashboardSummary` loaded every historical transaction row into Node.js to compute trends, categories, and YTD totals (`437.6ms` P95), and calculated YTD over `monthsBack` instead of January 1.
3. **Startup & schema evolution fragility:** `sequelize.sync()` could not safely evolve column types (`VARCHAR(10)` -> `DATE`), manage composite index replacements, or sequence server readiness deterministically.

## Decision Drivers

- Support zero-surprise, idempotent schema migrations (required for upcoming Categories, Rules, and Budgets tables).
- Keep interactive API P95 latency well below `50ms` as per-user transaction history grows.
- Ensure the HTTP server only listens after PostgreSQL connectivity, migrations, and legacy backfills succeed.

## Considered Options

- **Option 1: Continue using `sequelize.sync({ alter: true })` and in-memory JS filtering.**
  - _Pros:_ Minimal boilerplate.
  - _Cons:_ Unsafe for `ALTER COLUMN TYPE`, cannot drop/replace indexes cleanly, and degrades linearly with transaction volume.
- **Option 2: Umzug versioned migrations + native `DATE` + composite `(user_id, date DESC, id DESC)` index + SQL cursor pagination & `DATE_TRUNC` aggregations.**
  - _Pros:_ Idempotent, rollback-capable schema evolution; index-backed keyset pagination; O(1)-memory SQL summaries.
  - _Cons:_ Requires maintaining explicit migration scripts alongside Sequelize models.

## Decision Outcome

Chosen Option: **Option 2**, implemented across three coordinated layers:

1. **Umzug Migration Infrastructure & Ordered Startup (`migration-runner.ts`, `server/index.ts`):**
   - Adopted `umzug` with `SequelizeStorage` (`SequelizeMeta`) and idempotent baseline + incremental migrations in `server/migrations/`.
   - `startServer()` now strictly sequences: `db.sequelize.authenticate()` -> `runMigrations(db.sequelize)` (unless `SKIP_STARTUP_MIGRATIONS=true`) -> `backfillLegacyTransactions` -> RabbitMQ consumers & outbox relay -> `seedSandboxUser` -> `app.listen(PORT)`.
2. **Native `DATE`, Composite Index, and Keyset Cursor Pagination (`00000000000001-transactions-date-and-composite-index.ts`, `bank.service.ts`):**
   - Converted `transactions.date` from `VARCHAR(10)` to PostgreSQL `DATE` (`DataTypes.DATEONLY`) with pre-flight format validation.
   - Replaced standalone `transactions_user_id` and `transactions_date` indexes with composite `transactions_user_id_date_id_idx` on `("user_id", "date" DESC, "id" DESC)`.
   - Updated `listStoredTransactionsPage` to push filters, date bounds, and base64url `{ date, id }` keyset cursor pagination into SQL (`LIMIT limit + 1` to compute `hasMore` without `COUNT(*)`).
3. **PostgreSQL Dashboard Aggregations (`bank.service.ts`):**
   - Rewrote `getDashboardSummary` into 4 concurrent SQL queries: `DATE_TRUNC('month', "date")` monthly totals, single-pass `FILTER (WHERE ...)` quick stats including calendar YTD (`DATE_TRUNC('year', CURRENT_DATE)`), `GROUP BY` category spending, and `LIMIT 50` recent transactions using the composite index.

## Consequences

### Positive Impacts

- `GET /api/bank/transactions` P95 dropped from `459.8ms` to `13ms` (-97.2%) and `GET /api/bank/dashboard-summary` P95 dropped from `437.6ms` to `18ms` (-95.9%); overall `k6` throughput increased 4.5x (`45.98` -> `205.77 req/s`).
- Subsequent feature schemas (`rules`, `budget_defaults`, `budget_months`) now ship as clean, repeatable Umzug migrations.

### Negative Impacts / Trade-offs

- Schema changes must be reflected in both Sequelize models and a new numbered migration in `server/migrations/`.

## Validation & Benchmarks

- `server/test/transaction-schema.test.ts` verifies idempotent `runMigrations` execution and schema state.
- `grafana/k6` benchmark (`load-tests/k6-test.js`, 10 VUs / 20s / 5,023 transactions) recorded in [`docs/PERFORMANCE.md`](../PERFORMANCE.md).

## References & Related Artifacts

- [`server/services/infrastructure/migration-runner.ts`](../../server/services/infrastructure/migration-runner.ts)
- [`server/migrations/00000000000000-initial-schema.ts`](../../server/migrations/00000000000000-initial-schema.ts)
- [`server/migrations/00000000000001-transactions-date-and-composite-index.ts`](../../server/migrations/00000000000001-transactions-date-and-composite-index.ts)
- [`docs/PERFORMANCE.md`](../PERFORMANCE.md)
