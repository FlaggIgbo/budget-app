# Performance & Latency Bottlenecks

Use this document to log throughput, concurrency, and latency bottlenecks discovered across Budget App services (REST API, PostgreSQL queries, Redis cache, RabbitMQ workers), along with applied remedies and verification metrics.

---

## Summary Log

| ID | Date | Subsystem / Endpoint | Baseline (P95 / RPS) | Bottleneck Root Cause | Fix / Optimization | Post-Fix (P95 / RPS) | Status |
|----|------|----------------------|----------------------|-----------------------|--------------------|----------------------|--------|
| PB-01 | 2026-12-24 | `GET /api/bank/transactions` | 459.8ms P95 / 45.98 RPS overall (287 MB / 20s) | `date` stored as `VARCHAR(10)`, separate single-column indexes on `user_id` & `date`, and unpaginated JS filtering (`?limit=50` ignored; all 5,023 rows returned) | Migrate `date` to native `DATE`, add composite `(user_id, date DESC, id DESC)` index, push filters + keyset cursor pagination into SQL (PR #31) | **13ms P95** (-97.2%) / **205.77 RPS** (+347.5%) | Fixed |
| PB-02 | 2026-12-24 | `GET /api/bank/dashboard-summary` | 437.6ms P95 / 45.98 RPS overall | `db.Transaction.findAll({ where: { userId } })` loads entire transaction history into Node.js memory for JS grouping/sorting; YTD computed over `monthsBack` window instead of Jan 1 | Move monthly trend, category totals, and Jan 1 YTD totals into PostgreSQL SQL aggregation (`DATE_TRUNC` + `FILTER`) + `LIMIT 50` recent query (PR #32) | **18ms P95** (-95.9%) / **205.77 RPS** (+347.5%) | Fixed |

---

## Benchmark Environment & Overall Comparison

- **Date**: 2026-12-24
- **Tool**: `grafana/k6:latest` (`load-tests/k6-test.js`)
- **Scenario**: `K6_VUS=10 K6_DURATION=20s` (constant 10 VUs for 20s against local Express API + PostgreSQL 16 + Redis 7)
- **Dataset**: Sandbox user (`+15551234567`) with 2 enrollments, 3 accounts, and **5,023 transactions** spanning 2 years

| Metric | Before (PR #29) | After (PRs #30–#32) | Change |
|--------|-----------------|---------------------|--------|
| Checks Passed | 100.00% (965 / 965) | 100.00% (4,150 / 4,150) | 0.00% error rate |
| Overall Throughput (`http_reqs`) | `45.98 req/s` (967 reqs) | `205.77 req/s` (4,152 reqs) | **+347.5% (~4.5x)** |
| Overall `http_req_duration` P50 / P95 / P99 | `160.81ms` / `387.90ms` / `629.13ms` | `7.40ms` / `15.38ms` / `22.76ms` | **-96.0% P95 / -96.4% P99** |
| `transaction_fetch_duration_ms` P50 / P95 / Max | `181ms` / `459.8ms` / `1,843ms` | `8ms` / `13ms` / `27ms` | **-97.2% P95 (~35x faster)** |
| `dashboard_summary_duration_ms` P50 / P95 / Max | `249ms` / `437.6ms` / `697ms` | `12ms` / `18ms` / `42ms` | **-95.9% P95 (~24x faster)** |
| Data Received (20s window) | `287 MB` (`14 MB/s`) | `26 MB` (`1.3 MB/s`) | **-97.9% bytes/request** |
| k6 Thresholds | 2 crossed (`transaction_fetch`, `dashboard_summary`) | **All passed** (exit code 0) | Passing |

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
- **PR / Commit**: PR #32 (`dashboard-sql`)

#### 4. Post-Optimization Verification
- **Post-Fix Throughput**: `205.77 req/s` overall (`41.13 summary fetches/s`, **+348%**)
- **Post-Fix Latency (`dashboard_summary_duration_ms`)**:
  - P50: `12ms`
  - P95: `18ms` (**-95.9%**)
  - Max: `42ms`
- **Error Rate**: `0.00%`
- **Regression Checks Passed**: Yes (full server + client test suites and k6 checks 100% passing)
