# [ADR-0005] Remote Playwright E2E Against Deployed Lower Environments

## Metadata
- **Status**: Accepted
- **Date**: 2026-12-09
- **Related PR / Commit**: [`1f08f2b`](https://github.com/FlaggIgbo/budget-app/commit/1f08f2b2e55378d5e6aee656bad1eeb42fff2ebc) (`ci(e2e): add remote Playwright job for Vercel preview + Render dev`), [`d58731a`](https://github.com/FlaggIgbo/budget-app/commit/d58731adeec1595552c566e3024de687d20e634a), [`2d09a0b`](https://github.com/FlaggIgbo/budget-app/commit/2d09a0bf580e8ac5e96167ce3116878aad2e39e8)
- **Deciders**: Engineering Team
- **Consulted**: SRE, Frontend, Backend
- **Informed**: Engineering Team

---

## Context & Problem Statement
Following [ADR-0004](./0004-observability-sre-and-deployment-routing.md), CI ran Playwright E2E (`npm run test:e2e`) inside the `test` job against a locally booted Express server and ephemeral GitHub Actions service containers (PostgreSQL, Redis, RabbitMQ). While that validated local code wiring, it did not verify the actual deployed lower-environment topology:
1. **Deployment-specific routing and proxy gaps:** Vercel Edge Routing Middleware (`client/middleware.js`), `API_PROXY_TARGET` configuration, service worker (`/sw.js`) behavior, and Vercel Deployment Protection were never exercised in CI.
2. **Environment parity with Render Dev:** Cold starts, TLS/cookie behavior, CORS, and WebAuthn origin validation between ephemeral `*.vercel.app` preview URLs and `https://budget-app-api-dev.onrender.com` could fail in lower environments even when local CI E2E passed.
3. **CI `test` job duration and coupling:** Running Playwright Chromium inside the `push`/`pull_request` `test` job added browser setup and E2E runtime to every PR check before preview deployment even completed.

## Decision Drivers
- Ensure reliability by testing the real end-to-end user flows against the deployed **Vercel Preview** frontend and **Render Dev** backend before merging to `main`.
- Catch lower-environment configuration regressions (e.g., `API_PROXY_TARGET`, Vercel protection headers/cookies, WebAuthn preview origins, Render cold starts) automatically on every PR preview deployment.
- Keep local `npm run test:e2e` available for developer workflows while decoupling CI Playwright execution from the `test` unit/lint/build job.

## Considered Options
- **Option 1: Keep Playwright E2E only in the local `test` job.**
  - *Pros:* No dependency on external hosting availability or deployment protection secrets.
  - *Cons:* Misses real Vercel Edge middleware, Render dev API, cookie/CORS, and WebAuthn preview-origin issues.
- **Option 2: Run Playwright E2E in both the local `test` job and a remote job.**
  - *Pros:* Double coverage.
  - *Cons:* Duplicates E2E runtime and browser installation on every PR; slows down feedback on the `test` job.
- **Option 3: Split CI into fast `test` (lint/typecheck/unit/build) on `push`/`pull_request` and `remote-e2e` (`Remote Preview E2E`) on Vercel Preview `deployment_status` / `workflow_dispatch`.**
  - *Pros:* Tests the actual deployed lower-environment stack (Vercel Preview + Render Dev), validates real proxy/auth/SW behavior, and keeps `test` fast.
  - *Cons:* Requires `VERCEL_AUTOMATION_BYPASS_SECRET` in GitHub Secrets and Render dev API warm-up handling.

## Decision Outcome
Chosen Option: **Option 3 (Dedicated `remote-e2e` job against Vercel Preview + Render Dev)**, implemented across:
1. **Workflow Split (`.github/workflows/test.yml`):**
   - `test` runs on `push` and `pull_request` (`main`, `master`) for lint, server typecheck, server tests (against Postgres 16, Redis 7, RabbitMQ 3), client tests, and client build.
   - `remote-e2e` (`Remote Preview E2E`) triggers on `deployment_status` (`state == 'success'` and `environment == 'Preview'`) or `workflow_dispatch`.
   - Before running Playwright, `remote-e2e` polls `https://budget-app-api-dev.onrender.com/api/health` (up to 18 attempts at 5-second intervals) to absorb Render dev cold starts.
   - Executes `npm run test:e2e` with `TARGET_URL` (from `github.event.deployment_status.target_url`, defaulting to `https://budget-app-flagg.vercel.app` on `workflow_dispatch`), `API_URL=https://budget-app-api-dev.onrender.com`, and `VERCEL_AUTOMATION_BYPASS_SECRET`, uploading `recordings/*.webm` on failure.
2. **Vercel Deployment Protection Bypass (`scripts/e2e-playwright-flow.ts`):**
   - When `VERCEL_AUTOMATION_BYPASS_SECRET` is set, the Playwright browser context attaches `x-vercel-protection-bypass` via `extraHTTPHeaders`.
   - On remote runs, Test 1 first navigates to `${webUrl}/?x-vercel-protection-bypass=...&x-vercel-set-bypass-cookie=true` so browser-initiated fetches such as `/sw.js` authenticate through Vercel Deployment Protection.
3. **Preview-Origin WebAuthn Support (`server/services/authentication/passkey.service.ts`):**
   - In non-production environments (`NODE_ENV !== 'production'`), `getWebAuthnConfig` accepts `https://*.vercel.app` request origins alongside `localhost` and `127.0.0.1` so CDP Virtual Authenticator passkey registration and login work on ephemeral Vercel preview URLs against the Render dev API.

## Consequences
### Positive Impacts
- End-to-end reliability is verified against the real deployed lower environments (Vercel Preview SPA + Edge Middleware + Render Dev API + managed Postgres/Redis/RabbitMQ) rather than an ephemeral local harness.
- Eliminates redundant local Playwright execution from the `test` CI job while preserving `npm run test:e2e` for local developer runs.
- Automatically catches environment-level misconfigurations (missing `API_PROXY_TARGET`, WebAuthn origin mismatches, service worker auth issues) on PR previews.

### Negative Impacts / Trade-offs
- `remote-e2e` depends on Render Dev (`budget-app-api-dev.onrender.com`) and Vercel Preview availability, as well as the `VERCEL_AUTOMATION_BYPASS_SECRET` repository secret.
- Render Dev cold starts can add up to ~90 seconds to `remote-e2e` execution.

## Validation & Benchmarks
- Verified `Remote Preview E2E` passes end-to-end against Vercel Preview + Render Dev in PR #20 and PR #21 (`54ce1e3`).
- Verified Render dev warm-up loop, Vercel bypass cookie for `/sw.js`, and WebAuthn passkey flows on `*.vercel.app` preview URLs.

## References & Related Artifacts
- [`.github/workflows/test.yml`](../../.github/workflows/test.yml)
- [`scripts/e2e-playwright-flow.ts`](../../scripts/e2e-playwright-flow.ts)
- [`server/services/authentication/passkey.service.ts`](../../server/services/authentication/passkey.service.ts)
- [ADR-0004: Observability / SRE Stack, Vercel Preview Routing, and Real-API CI E2E](./0004-observability-sre-and-deployment-routing.md)
