# [ADR-0003] Bank Sync Idempotency, Transactional Outbox, and Checking Deposit Alerts

## Metadata
- **Status**: Accepted
- **Date**: 2026-11-30
- **Deciders**: Engineering Team
- **Consulted**: Backend, Reliability / SRE
- **Informed**: Engineering Team

---

## Context & Problem Statement
Budget App's bank synchronization pipeline (`sync.worker.ts`) is triggered by multiple concurrent sources: user login (`user.logged_in`), Plaid webhooks (`plaid.webhook.sync_updates_available`), new enrollments (`bank.enrollment.created`), and manual user syncs (`POST /api/bank/transactions/sync`).

Without stronger idempotency and atomicity guarantees, three failure modes existed:
1. **Concurrent sync races:** Simultaneous triggers for the same enrollment could make duplicate Plaid API calls with the same old `syncCursor` and race when advancing the cursor.
2. **Dual-write event loss:** Upserting transactions into PostgreSQL and separately publishing domain events (such as checking deposit alerts) to RabbitMQ meant a broker outage or mid-request crash could commit the DB write while permanently losing the notification event.
3. **Pending-to-posted transaction orphans:** When Plaid replaces a pending transaction with a posted transaction referencing `pending_transaction_id`, relying only on `removed` arrays risked leaving stale pending rows if payloads arrived out of order.

## Decision Drivers
- Prevent redundant Plaid API calls and cursor races under concurrent sync triggers.
- Guarantee at-least-once delivery of `bank.checking.deposit_detected` Web Push alerts even if RabbitMQ is temporarily unreachable.
- Keep external Plaid HTTP I/O outside PostgreSQL transactions to avoid holding DB locks over network latency.
- Maintain strict TypeScript safety for Plaid API objects and RabbitMQ priority levels.

## Considered Options
- **Option 1 — Direct DB writes + best-effort RabbitMQ publish (status quo):** Simple, but vulnerable to concurrent cursor races and dual-write event loss.
- **Option 2 — Content-hash `UNIQUE` constraint on transactions:** Prevents cross-provider duplicates, but breaks legitimate same-day identical purchases (e.g., two identical coffee transactions on the same day).
- **Option 3 — Redis per-enrollment mutex + single Postgres ACID transaction + Transactional Outbox (`outbox_events`) + `pending_transaction_id` cleanup:** Eliminates concurrent sync races and dual-write loss while preserving `transaction_id` as the authoritative unique key.

## Decision Outcome
Chosen Option: **Option 3**, implemented across four coordinated pieces:

1. **Per-Enrollment Redis Distributed Lock (`sync.worker.ts`):**
   - Acquires `sync:lock:<enrollmentId>` via `SET key token NX EX 60` before calling Plaid.
   - Concurrent callers return cached PostgreSQL accounts immediately instead of making duplicate Plaid requests.
   - Releases safely in `finally` via an atomic Lua compare-and-delete script so a slow worker never releases another worker's lock. Fails open if Redis is unavailable.
2. **Single PostgreSQL ACID Transaction (`sync.worker.ts`):**
   - Fetches Plaid accounts, balances, and `/transactions/sync` pages *outside* the DB transaction.
   - Commits transaction upserts (`ON CONFLICT (transaction_id)`), `removedIds` + `pending_transaction_id` deletions, account upserts (`ON CONFLICT (account_id)`), `enrollment.syncCursor` updates, and `OutboxEvent` rows inside a single `db.sequelize.transaction(...)`.
3. **Transactional Outbox & Checking Deposit Alerts (`OutboxEvent.ts`, `outbox.relay.ts`, `push.queue.ts`):**
   - On incremental syncs (`!isInitialSync`), brand-new transactions with `amount > 0` on `Plaid.AccountSubtype` `'checking'` accounts are inserted into `outbox_events` with `event_type = 'bank.checking.deposit_detected'` in the same DB transaction.
   - `outbox.relay.ts` polls unpublished rows every 2 seconds (and is nudged immediately on commit) using `SELECT ... FOR UPDATE SKIP LOCKED` for multi-replica safety, publishes to RabbitMQ, and stamps `published_at`.
   - `push.queue.ts` maps `bank.checking.deposit_detected` to a high-urgency Web Push alert deduplicated in Redis (`checking_deposit:<transactionId>`, 24-hour TTL).
4. **Typed Plaid Models & RabbitMQ Priority Enum (`plaid.adapter.ts`, `queue.service.ts`):**
   - Added official `plaid` SDK as a `devDependency` (`import type { Plaid } from 'plaid'`) for zero-runtime-overhead API typing.
   - Replaced loose `PRIORITY_*` integer constants with `enum SyncJobPriority { Normal = 1, Webhook = 5, High = 10 }` to satisfy RabbitMQ's integer `x-max-priority` / `priority` protocol with TypeScript type safety.

## Consequences
### Positive Impacts
- Zero duplicate Plaid syncs or cursor races under concurrent login + webhook + manual sync traffic.
- Atomic rollback if any DB write fails mid-sync (cursor never advances past uncommitted data).
- Checking deposit notifications survive RabbitMQ downtime and automatically flush once the broker recovers.

### Negative Impacts / Trade-offs
- Adds a lightweight 2-second DB polling query (`outbox_events WHERE published_at IS NULL`) and an extra table to maintain/prune periodically.
- Outbox delivery is at-least-once; downstream consumers must remain idempotent (satisfied by Redis `SET NX EX` dedupe in `push.worker.ts`).

### Operational / Migration Impact
- `db.sequelize.sync()` creates `outbox_events` automatically on startup; no destructive migration required.

## Validation & Benchmarks
- Unit tests in [`server/test/checking-deposit-notification.test.ts`](../../server/test/checking-deposit-notification.test.ts) verify:
  - Atomic DB transaction commits transactions, `pending_transaction_id` removals, cursor, and `OutboxEvent` rows together.
  - Initial backfill syncs (`syncCursor === null`), expenses, non-checking accounts, and already-stored transactions do not emit deposit alerts.
  - Per-enrollment Redis lock blocks concurrent Plaid calls and returns cached accounts.
  - `outboxRelay.flushOutboxBatch()` publishes unpublished rows to RabbitMQ and sets `publishedAt`.

## References & Related Artifacts
- [ADR-0002: Core Application Architecture](./0002-core-application-architecture.md)
- [`server/services/banking/sync.worker.ts`](../../server/services/banking/sync.worker.ts)
- [`server/models/OutboxEvent.ts`](../../server/models/OutboxEvent.ts)
- [`server/services/events/outbox.relay.ts`](../../server/services/events/outbox.relay.ts)
- [`server/push_service/push.queue.ts`](../../server/push_service/push.queue.ts)
