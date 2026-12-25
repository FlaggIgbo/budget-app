# Performance & Latency Bottlenecks

Use this document to log throughput, concurrency, and latency bottlenecks discovered across Budget App services (REST API, PostgreSQL queries, Redis cache, RabbitMQ workers), along with applied remedies and verification metrics.

---

## Summary Log

| ID | Date | Subsystem / Endpoint | Baseline (P95 / RPS) | Bottleneck Root Cause | Fix / Optimization | Post-Fix (P95 / RPS) | Status |
|----|------|----------------------|----------------------|-----------------------|--------------------|----------------------|--------|
| PB-01 | 2026-12-24 | `GET /api/bank/transactions` | 459.8ms P95 / 45.98 RPS overall (287 MB / 20s) | `date` stored as `VARCHAR(10)`, separate single-column indexes on `user_id` & `date`, and unpaginated JS filtering (`?limit=50` ignored; all 5,023 rows returned) | Migrate `date` to native `DATE`, add composite `(user_id, date DESC, id DESC)` index, push filters + cursor pagination into SQL | *Pending PR 5* | Investigating |
| PB-02 | 2026-12-24 | `GET /api/bank/dashboard-summary` | 437.6ms P95 / 45.98 RPS overall | `db.Transaction.findAll({ where: { userId } })` loads entire transaction history into Node.js memory for JS grouping/sorting; YTD computed over `monthsBack` window instead of Jan 1 | Move monthly trend, category totals, and Jan 1 YTD totals into PostgreSQL SQL aggregation (`DATE_TRUNC` + `FILTER`) | *Pending PR 5* | Investigating |

---

## Baseline Benchmark Environment

- **Date**: 2026-12-24
- **Tool**: `grafana/k6:latest` (`load-tests/k6-test.js`)
- **Scenario**: `K6_VUS=10 K6_DURATION=20s` (constant 10 VUs for 20s against local Express API + PostgreSQL 16 + Redis 7)
- **Dataset**: Sandbox user (`+15551234567`) with 2 enrollments, 3 accounts, and **5,023 transactions** spanning 2 years
- **Overall Baseline Summary**:
  - **Checks**: 100.00% passed (965 / 965), `failed_requests_rate`: `0.00%`
  - **Throughput**: `45.98 req/s` (967 HTTP requests, 193 iterations @ `9.18 iter/s`)
  - **Overall `http_req_duration`**: P50 `160.81ms` | P95 `387.90ms` | P99 `629.13ms`
  - **Data Received**: `287 MB` (`14 MB/s`)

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
- **Observed Behavior**: Every call to `GET /api/bank/transactions?limit=50` transfers ~1.4 MB of JSON (`287 MB` total over 20s) and triggers an in-memory sort/scan in PostgreSQL + JavaScript filtering in `bankService.listStoredTransactions`.
- **Diagnostic Tool Used**: `grafana/k6` + code inspection of `server/models/Transaction.ts` and `server/services/banking/bank.service.ts`
- **Root Cause Details**:
  - `transactions.date` is stored as `VARCHAR(10)` instead of native PostgreSQL `DATE`.
  - Separate single-column indexes exist on `user_id` and `date` instead of a composite `(user_id, date DESC, id DESC)` index.
  - `listStoredTransactions` fetches all rows for `userId` and filters/slices in JavaScript, and ignores the `limit` / `cursor` query parameters.

#### 3. Optimization Applied
- **Changes Implemented**:
  - *Planned in PR 3 (`db-optimizations`)*: Migrate `transactions.date` to `DATE`, add composite `(user_id, date DESC, id DESC)` index, and push filtering + keyset cursor pagination into SQL.
- **PR / Commit**: *Pending*

#### 4. Post-Optimization Verification
- **Post-Fix Throughput**: *Pending PR 5*
- **Post-Fix Latency**: *Pending PR 5*
- **Error Rate**: *Pending PR 5*
- **Regression Checks Passed**: *Pending PR 5*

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
  - `getDashboardSummary` executes `db.Transaction.findAll({ where: { userId } })` with no date bound, pulling every historical transaction into Node.js memory before filtering, grouping by month/category, and sorting in JavaScript.
  - YTD totals were summed only across the `monthsBack` slice rather than from Jan 1 of the current calendar year (`DATE_TRUNC('year', CURRENT_DATE)`).

#### 3. Optimization Applied
- **Changes Implemented**:
  - *Planned in PR 4 (`dashboard-sql`)*: Move monthly income/expense trends, current-month category breakdown, and Jan 1 YTD totals into PostgreSQL SQL aggregation (`DATE_TRUNC` + `FILTER`), and fetch recent transactions with `LIMIT 50`.
- **PR / Commit**: *Pending*

#### 4. Post-Optimization Verification
- **Post-Fix Throughput**: *Pending PR 5*
- **Post-Fix Latency**: *Pending PR 5*
- **Error Rate**: *Pending PR 5*
- **Regression Checks Passed**: *Pending PR 5*
