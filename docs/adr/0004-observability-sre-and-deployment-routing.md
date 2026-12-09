# [ADR-0004] Observability / SRE Stack, Vercel Preview Routing, and Real-API CI E2E

## Metadata
- **Status**: Accepted
- **Date**: 2026-11-30
- **Deciders**: Engineering Team
- **Consulted**: SRE, Frontend, Backend
- **Informed**: Engineering Team

---

## Context & Problem Statement
As Budget App matured toward production deployment (Angular SPA on Vercel, Express API + RabbitMQ consumers on Render) and `k6` load testing, four operational gaps emerged:
1. **No session-level log correlation:** Logs lacked a non-secret `session_id` and `request_id`, making it hard to trace which errors affected which user sessions or analyze user flows.
2. **Local SRE visibility for `k6` load testing:** There was no local metrics/log stack to visualize RPS, P50/P95/P99 latency, error rates, and event-loop lag during `k6` runs—while running heavy monitoring containers during everyday feature work would waste laptop resources.
3. **Vercel Preview deployments hitting Production API:** `client/vercel.json` hardcoded `/api/:path*` to the production Render backend, risking production data mutation from PR preview URLs.
4. **Mocked E2E tests and unprotected `main`:** Playwright E2E tests mocked all `/api/**` routes instead of exercising the real Express + PostgreSQL + Redis + RabbitMQ stack, and `main` lacked branch protection.

## Decision Drivers
- Trace every HTTP request, error, and background event by `session_id`, `user_id`, and `request_id` without ever logging secret session tokens.
- Support hosted observability/SRE (migrated to PostHog) while offering an opt-in local Grafana/Prometheus/Loki/Alloy stack for `k6` load testing.
- Strictly isolate Vercel Preview deployments from the Production Render backend.
- Catch lint, type, unit, and real-API E2E regressions before code can merge to `main`.

## Considered Options
- **Hosted SRE:** Sentry vs. Uptime Kuma vs. hosted log/observability tooling (later migrated to PostHog).
- **Local SRE:** Always-on containers vs. **Opt-in Docker Compose `sre` profile** (`--profile sre`).
- **Vercel Preview routing:** Static `vercel.json` rewrites (cannot read env vars per environment) vs. **Vercel Edge Routing Middleware (`client/middleware.js`)**.
- **Playwright E2E:** Mocked `/api/**` routes vs. **Real Express API + Postgres/Redis/RabbitMQ service containers**.

## Decision Outcome
1. **`AsyncLocalStorage` Session Correlation (`logger.service.ts`, `requestLogger.ts`, `sentry.service.ts`):**
   - `session.service.ts` generates a non-secret `sess_<uuid>` per session (stored in Redis alongside `userId`) and binds `session_id` + `user_id` into Node's `AsyncLocalStorage` log context.
   - `requestLogger.ts` assigns `X-Request-Id` and emits structured JSON `http_request` logs; `requireAuth.ts` emits `X-Session-Id`.
   - `logger.service.ts` emits JSON logs and optionally ships them to local Loki (`LOKI_URL`), with `sentry.service.ts` forwarding `captureException` / `captureMessage` calls through `logger.service.ts`.
2. **Opt-in Local SRE Stack (`docker-compose.yml`, `localhost-sre/`, `metrics.service.ts`):**
   - Added `prom-client` metrics at `GET /metrics` (`budget_app_http_requests_total`, `budget_app_http_request_duration_seconds`, `budget_app_http_requests_in_flight`, and Node.js runtime metrics).
   - Added Grafana (`3000`), Prometheus (`9090`, scraping `host.docker.internal:4000/metrics` every 5s), Loki (`3100`), and Alloy (`12345`) under `profiles: ['sre']` (`npm run sre:up` / `npm run sre:down`) with a pre-built `k6` Grafana dashboard.
3. **Vercel Edge Middleware Routing (`client/middleware.js`, `client/vercel.json`):**
   - Removed the hardcoded `/api/:path*` rewrite from `client/vercel.json`.
   - `client/middleware.js` routes `VERCEL_ENV=production` to the production Render URL and Preview/Dev to `API_PROXY_TARGET` (failing closed with `503` if unset on Preview).
4. **Real-API Playwright E2E & CI Branch Protection (`scripts/e2e-playwright-flow.ts`, `.github/workflows/test.yml`):**
   - Removed mocked `/api/**` routes and Test 0 (font/PWA checks better suited to screenshot tests); E2E now boots the real Express server and tests against live PostgreSQL, Redis, and RabbitMQ (including RFC 8291 P-256 Web Push key validation).
   - Updated `.github/workflows/test.yml` with `redis:7` and `rabbitmq:3` service containers, `npm run lint`, `PLAID_ENV: sandbox`, and `npm run test:e2e` (uploading failure recordings). Enabled GitHub branch protection on `main` requiring the `test` check to pass before merging.
   - *Update (2026-12-09):* CI Playwright E2E execution was moved from the local `test` job to the dedicated `remote-e2e` job targeting deployed lower environments (Vercel Preview + Render Dev); see [ADR-0005](./0005-remote-preview-e2e-testing.md).

## Consequences
### Positive Impacts
- End-to-end session observability (`session_id`, `user_id`, `request_id`) in structured logs and local Grafana/Loki.
- One-command local SRE dashboards (`npm run sre:up`) for `k6` load testing without impacting daily dev resource usage.
- Vercel Preview builds can no longer accidentally mutate production data.
- CI validates the real backend + frontend integration before any merge triggers Vercel/Render deploys.

### Negative Impacts / Trade-offs
- Vercel Preview deployments require setting `API_PROXY_TARGET` in Vercel Project Settings (by design, fail-closed).
- CI runtime increases modestly due to Playwright Chromium installation and real-API E2E execution.

## Validation & Benchmarks
- Unit tests in [`server/test/logger.test.ts`](../../server/test/logger.test.ts) verify `AsyncLocalStorage` propagation, `sess_` ID generation, and sliding session TTL refresh.
- Verified `npm run test:e2e` passes all 7 suites against real Express + PostgreSQL + Redis + RabbitMQ.
- Verified `GET /metrics`, Prometheus, Grafana, Loki, and Alloy health checks locally.

## References & Related Artifacts
- [`server/services/infrastructure/logger.service.ts`](../../server/services/infrastructure/logger.service.ts)
- [`server/services/infrastructure/metrics.service.ts`](../../server/services/infrastructure/metrics.service.ts)
- [`client/middleware.js`](../../client/middleware.js)
- [`localhost-sre/grafana/provisioning/dashboards/json/budget-app-sre.json`](../../localhost-sre/grafana/provisioning/dashboards/json/budget-app-sre.json)
- [`.github/workflows/test.yml`](../../.github/workflows/test.yml)
