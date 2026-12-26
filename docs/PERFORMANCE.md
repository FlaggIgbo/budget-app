# Performance & Latency Bottlenecks

Use this document to log throughput, concurrency, and latency bottlenecks discovered across Budget App services (REST API, PostgreSQL queries, Redis cache, RabbitMQ workers), along with applied remedies and verification metrics.

---

## Summary Log

| ID    | Date       | Subsystem / Endpoint                                               | Baseline (P95 / RPS)                           | Bottleneck Root Cause                                                                                                                                                                | Fix / Optimization                                                                                                                                                                                                                                                  | Post-Fix (P95 / RPS)                                                      | Status            |
| ----- | ---------- | ------------------------------------------------------------------ | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------- |
| PB-01 | 2026-12-24 | `GET /api/bank/transactions`                                       | 459.8ms P95 / 45.98 RPS overall (287 MB / 20s) | `date` stored as `VARCHAR(10)`, separate single-column indexes on `user_id` & `date`, and unpaginated JS filtering (`?limit=50` ignored; all 5,023 rows returned)                    | Migrate `date` to native `DATE`, add composite `(user_id, date DESC, id DESC)` index, push filters + keyset cursor pagination into SQL (PR #31)                                                                                                                     | **13ms P95** (-97.2%) / **205.77 RPS** (+347.5%)                          | Fixed             |
| PB-02 | 2026-12-24 | `GET /api/bank/dashboard-summary`                                  | 437.6ms P95 / 45.98 RPS overall                | `db.Transaction.findAll({ where: { userId } })` loads entire transaction history into Node.js memory for JS grouping/sorting; YTD computed over `monthsBack` window instead of Jan 1 | Move monthly trend, category totals, and Jan 1 YTD totals into PostgreSQL SQL aggregation (`DATE_TRUNC` + `FILTER`) + `LIMIT 50` recent query (PR #32; transfer/refund `FILTER` updated in PR #44)                                                                  | **18ms P95** (-95.9%) / **205.77 RPS** (+347.5%)                          | Fixed             |
| PB-03 | 2026-12-25 | `POST /api/bank/rules/:ruleId/apply` & `budget_app.rule_backfills` | _Design-time mitigation_                       | Synchronous scanning & per-row updates over thousands of historical transactions on rule create/edit/apply would block HTTP request threads                                          | Offload retroactive evaluation to RabbitMQ consumer (`budget_app.rule_backfills`, `prefetch: 2`) scanning in `BATCH_SIZE = 500` chunks with bulk `UPDATE WHERE id IN (...)` (PR #37/#38); `OFFSET` pagination remains a future keyset-cursor candidate at 10k+ rows | Async `200` enqueue; _k6 benchmark pending_                               | Mitigated (Async) |
| PB-04 | 2026-12-26 | `GET /api/budgets` (`getMonthlyBudget`)                            | _Design-time mitigation_                       | Naive rollover calculation would load raw transactions from `start_month` through `targetMonth` into Node.js memory (PB-02 anti-pattern)                                             | Run 1 SQL `DATE_TRUNC('month', "date") ... GROUP BY` aggregation over `transactions_user_id_date_id_idx` in parallel with `BudgetDefault` & `BudgetMonth` queries; compute integer-cents rollover over monthly aggregates (PR #43/#44)                              | SQL-aggregated (`O(months × categories)` JS math); _k6 benchmark pending_ | Mitigated (SQL)   |

---

## Benchmark Environment & Overall Comparison

- **Date**: 2026-12-24
- **Tool**: `grafana/k6:latest` (`load-tests/k6-test.js`)
- **Scenario**: `K6_VUS=10 K6_DURATION=20s` (constant 10 VUs for 20s against local Express API + PostgreSQL 16 + Redis 7)
- **Dataset**: Sandbox user (`+15551234567`) with 2 enrollments, 3 accounts, and **5,023 transactions** spanning 2 years

| Metric                                          | Before (PR #29)                                      | After (PRs #30–#32)              | Change                       |
| ----------------------------------------------- | ---------------------------------------------------- | -------------------------------- | ---------------------------- |
| Checks Passed                                   | 100.00% (965 / 965)                                  | 100.00% (4,150 / 4,150)          | 0.00% error rate             |
| Overall Throughput (`http_reqs`)                | `45.98 req/s` (967 reqs)                             | `205.77 req/s` (4,152 reqs)      | **+347.5% (~4.5x)**          |
| Overall `http_req_duration` P50 / P95 / P99     | `160.81ms` / `387.90ms` / `629.13ms`                 | `7.40ms` / `15.38ms` / `22.76ms` | **-96.0% P95 / -96.4% P99**  |
| `transaction_fetch_duration_ms` P50 / P95 / Max | `181ms` / `459.8ms` / `1,843ms`                      | `8ms` / `13ms` / `27ms`          | **-97.2% P95 (~35x faster)** |
| `dashboard_summary_duration_ms` P50 / P95 / Max | `249ms` / `437.6ms` / `697ms`                        | `12ms` / `18ms` / `42ms`         | **-95.9% P95 (~24x faster)** |
| Data Received (20s window)                      | `287 MB` (`14 MB/s`)                                 | `26 MB` (`1.3 MB/s`)             | **-97.9% bytes/request**     |
| k6 Thresholds                                   | 2 crossed (`transaction_fetch`, `dashboard_summary`) | **All passed** (exit code 0)     | Passing                      |

---

## Bottleneck Investigations

### [PB-01] Transaction Fetch Latency & Unbounded Payload Size

#### 1. Baseline Profile

- **Target Endpoint / Worker**: `GET /api/bank/transactions?limit=50`
- **Test Scenario**: 10 VUs for 20s using `load-tests/k6-test.js` (5,023 transactions for user)
- **Baseline Throughput**: `45.98 req/s` overall (`9.18 txn fetches/s`)
- **Baseline Latency (`transaction_fetch_duration_ms`)**:
  - P50: `181ms`
  - P95: `459.8ms` (threshold `<400ms` **crossed**)
  - Max: `1,843ms`
- **Error Rate**: `0.00%`

#### 2. Root Cause Analysis

- **Observed Behavior**: Every call to `GET /api/bank/transactions?limit=50` transferred ~1.4 MB of JSON (`287 MB` total over 20s) and triggered an in-memory sort/scan in PostgreSQL + JavaScript filtering in `bankService.listStoredTransactions`.
- **Diagnostic Tool Used**: `grafana/k6` + code inspection of `server/models/Transaction.ts` and `server/services/banking/bank.service.ts`
- **Root Cause Details**:
  - `transactions.date` was stored as `VARCHAR(10)` instead of native PostgreSQL `DATE`.
  - Separate single-column indexes existed on `user_id` and `date` instead of a composite `(user_id, date DESC, id DESC)` index.
  - `listStoredTransactions` fetched all rows for `userId` and filtered/sliced in JavaScript, ignoring the `limit` / `cursor` query parameters.

#### 3. Optimization Applied

- **Changes Implemented**:
  - Added versioned Umzug migration infrastructure and fixed server startup race (PR #30).
  - Migrated `transactions.date` to native PostgreSQL `DATE` (`DataTypes.DATEONLY`), replaced redundant standalone indexes with composite `(user_id, date DESC, id DESC)`, and pushed filtering + keyset cursor pagination into SQL (PR #31).
- **PR / Commit**: PR #30 (`migration-infra`), PR #31 (`db-optimizations`)

#### 4. Post-Optimization Verification

- **Post-Fix Throughput**: `205.77 req/s` overall (`41.13 txn fetches/s`, **+348%**)
- **Post-Fix Latency (`transaction_fetch_duration_ms`)**:
  - P50: `8ms`
  - P95: `13ms` (**-97.2%**)
  - Max: `27ms`
- **Error Rate**: `0.00%`
- **Regression Checks Passed**: Yes (full server + client test suites and k6 checks 100% passing)

---

### [PB-02] Dashboard Summary In-Memory Aggregation

#### 1. Baseline Profile

- **Target Endpoint / Worker**: `GET /api/bank/dashboard-summary?months=3`
- **Test Scenario**: 10 VUs for 20s using `load-tests/k6-test.js` (5,023 transactions for user)
- **Baseline Throughput**: `45.98 req/s` overall (`9.18 summary fetches/s`)
- **Baseline Latency (`dashboard_summary_duration_ms`)**:
  - P50: `249ms`
  - P95: `437.6ms` (threshold `<400ms` **crossed**)
  - Max: `697ms`
- **Error Rate**: `0.00%`

#### 2. Root Cause Analysis

- **Observed Behavior**: High Node.js heap churn and P95 latency >400ms as transaction history grows.
- **Diagnostic Tool Used**: `grafana/k6` + code inspection of `server/services/banking/bank.service.ts`
- **Root Cause Details**:
  - `getDashboardSummary` executed `db.Transaction.findAll({ where: { userId } })` with no date bound, pulling every historical transaction into Node.js memory before filtering, grouping by month/category, and sorting in JavaScript.
  - YTD totals were summed only across the `monthsBack` slice rather than from Jan 1 of the current calendar year (`DATE_TRUNC('year', CURRENT_DATE)`).

#### 3. Optimization Applied

- **Changes Implemented**:
  - Rewrote `getDashboardSummary` to run 4 concurrent PostgreSQL queries using `DATE_TRUNC('month', date)`, `FILTER (WHERE ...)` for monthly + Jan 1 YTD totals, `GROUP BY category`, and `LIMIT 50` on the composite index for recent transactions (PR #32).
  - Updated `FILTER` expressions in PR #44 (`feat/budgets-3-service-and-totals`) to exclude `Transfer` alongside `Income` and sum `-"amount"` so refunds reduce net expenses without adding extra queries or JS row scans.
- **PR / Commit**: PR #32 (`dashboard-sql`), PR #44 (`feat/budgets-3-service-and-totals`)

#### 4. Post-Optimization Verification

- **Post-Fix Throughput**: `205.77 req/s` overall (`41.13 summary fetches/s`, **+348%**)
- **Post-Fix Latency (`dashboard_summary_duration_ms`)**:
  - P50: `12ms`
  - P95: `18ms` (**-95.9%**)
  - Max: `42ms`
- **Error Rate**: `0.00%`
- **Regression Checks Passed**: Yes (full server + client test suites and k6 checks 100% passing)

---

### [PB-03] Asynchronous Rule Backfills (`budget_app.rule_backfills`)

#### 1. Baseline & Risk Profile

- **Target Endpoint / Worker**: `POST /api/bank/rules/:ruleId/apply` (and `applyToPast` on `POST /api/bank/rules`, `PATCH /api/bank/rules/:ruleId`) -> RabbitMQ worker `server/services/jobs/rule-backfill.worker.ts`
- **Risk Addressed**: Evaluating user rules retroactively across thousands of stored transactions inside an HTTP handler would block API threads and risk request timeouts.

#### 2. Architectural Mitigation Applied

- **Changes Implemented**:
  - HTTP routes enqueue a lightweight `rule.backfill.requested` domain event onto `budget_app.events` and return immediately (`200` / `201` / `202`-style async response).
  - `startRuleBackfillConsumer()` (`budget_app.rule_backfills`, `prefetch: 2`) evaluates predicates in `BATCH_SIZE = 500` batches and applies a single bulk `UPDATE transactions ... WHERE id IN (...)` per batch while skipping `category_source = 'user'` unless `overwriteManual: true` (PR #37, PR #38).
  - User rules fetched during Plaid sync (`sync.worker.ts`) are loaded once per enrollment sync via `rules_user_id_priority_idx` (`(user_id, priority ASC)`) rather than per transaction.
- **PR / Commit**: PR #35 (`feat/rules-1-schema`), PR #37 (`feat/rules-3-backfill-worker`), PR #38 (`feat/rules-4-api`)

#### 3. Remaining Scaling Candidates & Verification Status

- **Known Scaling Note**: `applyRuleToPastTransactions` currently paginates with `ORDER BY id ASC LIMIT 500 OFFSET ?`, which scans `O(offset)` rows on deep pages and does not use the `transactions_user_id_date_id_idx` composite index. Replacing `OFFSET` with `(date DESC, id DESC)` or `id > lastId` keyset pagination is recommended before per-user histories reach 10k+ rows.
- **Verification**: Unit and worker integration coverage in `server/test/rule-backfill.test.ts` and `server/test/rules-api.test.ts`; live `k6` load benchmark pending.

---

### [PB-04] Monthly Budget & Rollover Aggregation (`GET /api/budgets`)

#### 1. Baseline & Risk Profile

- **Target Endpoint**: `GET /api/budgets?month=YYYY-MM&tz=<IANA>` (`server/services/budgets/budget.service.ts`, `budget.calculator.ts`)
- **Risk Addressed**: Computing leftovers-only rollover from each category's `start_month` across multi-year transaction histories in Node.js would reintroduce PB-02's unbounded row-fetch and heap churn bottleneck.

#### 2. Architectural Mitigation Applied

- **Changes Implemented**:
  - `getMonthlyBudget` runs `BudgetDefault.findAll`, `BudgetMonth.findAll` (`month <= targetMonthKey`, indexed by `budget_months_user_id_month_idx`), and a single PostgreSQL aggregation query (`DATE_TRUNC('month', "date") ... GROUP BY DATE_TRUNC('month', "date"), COALESCE(NULLIF("category", ''), 'Other')` filtering `user_id`, `[earliestStartMonth, targetMonthEnd]`, and `NOT IN ('Income', 'Transfer')`) concurrently via `Promise.all`.
  - `computeMonthlyBudgetSnapshot` processes only the compact monthly category aggregates in integer cents (`O(months × categories)`).
  - Historical month targets are frozen eagerly on `upsertBudgetDefault` / `deleteBudgetDefault` via `freezePriorMonths` (`bulkCreate(..., { ignoreDuplicates: true })`) so `GET /api/budgets` remains strictly read-only.
- **PR / Commit**: PR #41 (`feat/budgets-1-schema`), PR #43 (`feat/budgets-2-calculator`), PR #44 (`feat/budgets-3-service-and-totals`), PR #42 (`feat/budgets-4-api`)

#### 3. Remaining Scaling Candidates & Verification Status

- **Sync Pipeline Batching Note**: `sync.worker.ts` pre-fetches existing transaction provenance in a single `WHERE transaction_id IN (...)` query, but still executes `await db.Transaction.upsert(...)` sequentially per incoming transaction inside the ACID transaction; converting this to `bulkCreate(..., { updateOnDuplicate })` is a clean future optimization for large initial backfills.
- **k6 Harness Coverage Note**: `load-tests/k6-test.js` currently benchmarks `/api/profile`, `/api/bank/accounts`, `/api/bank/transactions`, `/api/bank/dashboard-summary`, and optional `/api/chat` (and PR #34 disabled rate limits outside production/test so local `k6` runs are unthrottled). Adding `GET /api/budgets` and `GET /api/bank/rules` scenarios to `load-tests/k6-test.js` and capturing a post-PR #46 baseline is pending against a running local stack.
- **Verification**: Unit and API integration coverage in `server/test/budget-calculator.test.ts`, `server/test/budget-service.test.ts`, and `server/test/budget-api.test.ts`.
