# Architecture Decision Records (ADRs)

This directory documents key architectural, infrastructural, and data engineering decisions for the **Budget App** platform.

## Decision Log

| Number | Date | Title | Status |
|--------|------|-------|--------|
| [0001](./0001-record-architecture-decisions.md) | 2026-11-24 | Record Architecture Decisions | Accepted |
| [0002](./0002-core-application-architecture.md) | 2026-11-28 | Core Application Architecture: Web Push API, Event-Driven Plaid Webhooks, RabbitMQ Event Bus, and Redis Session Management | Accepted (Updated) |
| [0003](./0003-sync-idempotency-and-transactional-outbox.md) | 2026-11-30 | Bank Sync Idempotency, Transactional Outbox, and Checking Deposit Alerts | Accepted |
| [0004](./0004-observability-sre-and-deployment-routing.md) | 2026-11-30 | Observability / SRE Stack, Vercel Preview Routing, and Real-API CI E2E | Accepted |
| [0005](./0005-remote-preview-e2e-testing.md) | 2026-12-09 | Remote Playwright E2E Against Deployed Lower Environments | Accepted |

## ADR Lifecycle

- **Proposed**: Under discussion and design review.
- **Accepted**: Decision approved for implementation or active in codebase.
- **Rejected**: Evaluated but not adopted.
- **Superseded**: Replaced by a newer decision (link to superseding ADR).
- **Deprecated**: Retired architectural pattern or technology.

## Creating a New ADR

1. Copy [`template.md`](./template.md) to `XXXX-<title-in-kebab-case>.md`.
2. Document context, alternatives evaluated, decision rationale, and operational trade-offs.
3. Update the index table above.
