# 0002. Core Application Architecture: Web Push API, Event-Driven Plaid Webhooks, RabbitMQ Event Bus, and Redis Session Management

## Metadata
- **Status**: Accepted (Updated)
- **Date**: 2026-11-28
- **Related PR / Commit**: [`29f3d8a`](https://github.com/FlaggIgbo/budget-app/commit/29f3d8abab4d19674aa8bc5179f082ca7b1bbcc9) (`feat(server): move to event-driven RabbitMQ bus with Plaid webhooks and remove cron`)
- **Deciders**: Engineering Team
- **Consulted**: Security, Frontend, Backend Contributors
- **Informed**: All Team Members

---

## Context & Problem Statement
Budget App originally used synchronous inline Plaid calls on `GET` endpoints and an in-process 24-hour cron scheduler to pull banking data. This caused high REST API response latency, multi-replica race conditions, and up to 24 hours of data staleness.

To resolve this, the architecture transitioned to an event-driven model addressing core system requirements:
1. **Low-Latency REST Reads**: Interactive `GET` endpoints read purely from PostgreSQL without blocking on external banking APIs.
2. **Real-Time Freshness**: Plaid webhooks immediately ingest upstream transaction updates instead of waiting for periodic cron intervals.
3. **Multi-Replica Scalability & Fault Isolation**: A durable RabbitMQ event bus decouples sync and push notification consumers, eliminates duplicate cron executions across server replicas, and provides dead-letter queue resilience.
4. **Native-Like Mobile User Engagement**: Offline-capable background budget alerts via W3C Push API / VAPID web-push for Progressive Web App (PWA) clients.
5. **Session Security**: Automatic sign-out after inactivity via Redis-backed token TTLs to safeguard financial accounts.

## Architectural Decisions

### 1. PushSubscription & Push API for Progressive Web App (PWA)
- **Decision**: Implemented W3C `PushSubscription` and the `Push API` web libraries (backed by VAPID web-push on the server) to deliver background budget alerts, transaction notifications, and account sync updates.
- **Rationale**: Enables Progressive Web App (PWA) capabilities without native app store deployment overhead, ensuring re-engagement even when the browser tab is closed.

### 2. Event-Driven Plaid Webhooks & RabbitMQ Domain Event Bus (Replacing Cron Polling)
- **Decision**: Removed the in-process daily cron scheduler and synchronous inline Plaid syncs on `GET` endpoints. Instead, Plaid webhooks (`POST /api/bank/webhooks/plaid`, verified via `Plaid-Verification` ES256 JWT + SHA-256 body hash), user logins, and bank enrollments emit domain events onto a durable RabbitMQ topic exchange (`budget_app.events`). Dedicated RabbitMQ consumers (`budget_app.bank_sync_jobs` and `budget_app.push_notifications` + DLQ) subscribe independently to relevant routing keys (`user.logged_in`, `plaid.webhook.sync_updates_available`, `plaid.webhook.item_error`, `bank.enrollment.created`, `bank.sync.completed`, `bank.checking.deposit_detected`, `push.notification.requested`). See [ADR-0003](./0003-sync-idempotency-and-transactional-outbox.md) for sync locking and transactional outbox delivery.
- **Rationale**: Decouples producers from consumers, insulates interactive `GET` endpoints so they read purely from PostgreSQL, eliminates duplicate cron execution across multi-replica deployments, and delivers near-real-time updates when banks report new transactions.

### 3. Redis-Backed Auth Session Tokens with Sliding Inactivity TTL
- **Decision**: Utilizing Redis key-value storage for authentication session tokens, configured with a sliding time-to-live (TTL) expiration window refreshed on every verified request (`verifySessionToken` + browser cookie `Max-Age`) that automatically invalidates inactive sessions. Each session also carries an opaque non-secret `session_id` (`sess_<uuid>`) for structured SRE log correlation (see [ADR-0004](./0004-observability-sre-and-deployment-routing.md)).
- **Rationale**: Enforces automatic session termination after a specified duration for financial security, prevents stale credential reuse, and provides instant O(1) session invalidation upon explicit logout.

## Consequences
### Positive Impacts
- **PWA Experience**: Direct OS-level push notifications to mobile and desktop users via standard web primitives.
- **True Event-Driven Decoupling**: Bank sync workers emit `bank.sync.completed` without knowing about the push notification service; Plaid webhooks trigger incremental syncs immediately; `GET` endpoints stay fast by reading only from PostgreSQL.
- **Financial-Grade Security**: Storing tokens in Redis with expiring TTL guarantees automated sign-out of idle users, and Plaid webhook JWT verification prevents forged sync triggers.

### Negative Impacts / Trade-offs & Future Work
- **RabbitMQ & Redis Dependencies**: Event-driven sync/push pipelines require healthy RabbitMQ availability, and authentication verification requires Redis availability.
- **Public Webhook Endpoint**: Receiving live Plaid webhooks requires configuring a publicly reachable HTTPS `PLAID_WEBHOOK_URL`.
