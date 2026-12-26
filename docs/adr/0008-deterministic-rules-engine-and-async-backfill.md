# [ADR-0008] Deterministic User Rules Engine and Asynchronous RabbitMQ Backfill

## Metadata

- **Status**: Accepted
- **Date**: 2026-12-25
- **Related PRs**: PR #35 (`feat/rules-1-schema`), PR #36 (`feat/rules-2-matcher-engine`), PR #37 (`feat/rules-3-backfill-worker`), PR #38 (`feat/rules-4-api`), PR #39 (`feat/rules-5-client`), PR #40 (`chore/update-visual-baselines`)
- **Deciders**: Engineering Team
- **Consulted**: Backend, Frontend, Reliability / SRE
- **Informed**: Engineering Team

---

## Context & Problem Statement

Following Part 1 (canonical categorization and edit protection), users needed Part 2 of the **Budgets and Rules Engine** specification: the ability to define personal categorization rules (e.g., _"anything from Nomans is Dining"_) that run both on incoming Plaid syncs and retroactively against historical transactions.

Key architectural questions had to be resolved:

1. **Conflict resolution:** When multiple rules match a transaction, how is the winner selected—user priority order, specificity heuristics, or ML ranking?
2. **Reusability:** The predicate matcher is planned for future spending/deposit alert triggers, so condition evaluation cannot be coupled directly to category assignment.
3. **Retroactive application latency & safety:** Applying a rule across thousands of historical transactions synchronously inside `POST /api/bank/rules` would block HTTP requests, and careless updates could overwrite manual user edits.

## Decision Drivers

- Keep rule evaluation deterministic, predictable, and debuggable by users (`priority` ordering).
- Never overwrite manual user edits (`category_source = 'user'`) unless explicitly requested.
- Decouple predicate evaluation from category actions so future alert workflows (`NOTIFY_ALERT`) share the exact same matcher.
- Offload retroactive scans to the existing RabbitMQ event bus (`budget_app.events`).

## Considered Options

- **Option 1: ML-ranked or specificity-heuristic rule resolution + synchronous SQL/JS backfill.**
  - _Pros:_ Automatic tie-breaking without manual ordering.
  - _Cons:_ Non-deterministic to users when rules overlap; synchronous backfill blocks API responses on large histories.
- **Option 2: Priority-ordered deterministic matcher (decoupled from actions) + asynchronous RabbitMQ batched backfill worker.**
  - _Pros:_ Explicit user-controlled precedence (`priority ASC`, first match wins); reusable predicate engine; non-blocking HTTP API; manual edits protected by default.
  - _Cons:_ Users order conflicting rules explicitly (supported via `PUT /api/bank/rules/reorder`), and backfills are eventually consistent rather than synchronous.

## Decision Outcome

Chosen Option: **Option 2**, implemented across four layers:

1. **Schema & Provenance (`00000000000002-create-rules-and-matched-rule-id.ts`, `Rule.ts`, `Transaction.ts`):**
   - Created `rules` (`id`, `user_id`, `name`, `priority`, `match_type` `ALL | ANY`, `conditions` `JSONB`, `action` `JSONB`) indexed on `(user_id, priority ASC)`.
   - Added `transactions.matched_rule_id` (`UUID REFERENCES rules(id) ON DELETE SET NULL`) so rule-assigned rows record which rule matched while preserving category history if a rule is later deleted.
2. **Decoupled Action-Agnostic Predicate Matcher (`server/services/rules/matcher.ts`):**
   - `evaluateCondition`, `matchesRule`, and `evaluateRules` evaluate `RuleCondition` predicates over `merchant`, `bank_text` / `raw_description`, `account` / `account_id`, and `amount` (`equals`, `contains`, `starts_with`, `ends_with`, `regex` with safe try/catch, `gt`, `gte`, `lt`, `lte`, `between`, `incoming`, `outgoing` + `direction`).
   - Rules return `{ matchedRule, action }` where `RuleActionType` supports `'SET_CATEGORY' | 'NOTIFY_ALERT'`, keeping condition evaluation independent of category persistence.
   - `categorizeTransaction()` enforces the full authority chain: `user` (preserved by sync/backfill) -> user `rules` (by `priority ASC`) -> repo default `CATEGORIZATION_RULES` -> Plaid fallback.
3. **Rule CRUD & Reorder API (`server/services/rules/rule.service.ts`, `rule.controller.ts`, `bank.routes.ts`):**
   - Exposed `GET /api/bank/rules`, `POST /api/bank/rules`, `PATCH /api/bank/rules/:ruleId`, `PUT /api/bank/rules/reorder`, `DELETE /api/bank/rules/:ruleId`, and `POST /api/bank/rules/:ruleId/apply`.
   - `createRule` and `updateRule` accept `{ applyToPast, overwriteManual }` to optionally enqueue an immediate backfill.
4. **Asynchronous RabbitMQ Backfill Worker (`server/services/jobs/rule-backfill.worker.ts`, `eventBus.service.ts`):**
   - Added `DomainEvents.RULE_BACKFILL_REQUESTED` (`rule.backfill.requested`) and `DomainEvents.RULE_BACKFILL_COMPLETED` (`rule.backfill.completed`).
   - Dedicated queue `budget_app.rule_backfills` (`prefetch: 2`, started in `server/index.ts`) scans user transactions in `BATCH_SIZE = 500` chunks, filtering out `category_source = 'user'` unless `overwriteManual: true`, and bulk-updates matching rows (`category`, `category_source = 'rule'`, `matched_rule_id`).
5. **Frontend Management UI (`RuleService`, `RulesDialogComponent`, `DashboardComponent`):**
   - Added rule creation/editing, condition builder, priority reordering, manual-overwrite opt-in, and retroactive apply triggers directly from the dashboard and transaction detail workflow.

## Consequences

### Positive Impacts

- Deterministic rule precedence (`user > user rule > repo rule > plaid`) prevents silent sync/rule surprises and keeps manual edits safe.
- Retroactive rule application stays non-blocking on the REST API and reuses the production RabbitMQ infrastructure.
- Future Push/Alert rules can reuse `evaluateRules()` directly without rewriting matching logic.

### Negative Impacts / Trade-offs

- `applyRuleToPastTransactions` currently iterates batches with `ORDER BY id ASC LIMIT 500 OFFSET ?`; for users with very large histories (10k+ rows), deep offsets scan `O(offset)` rows unless upgraded to keyset pagination (tracked in [`docs/PERFORMANCE.md`](../PERFORMANCE.md)).
- `sync.worker.ts` currently does not automatically re-run lower-priority rules if a user deletes a rule until a backfill or sync occurs.

## Validation & Benchmarks

- [`server/test/rules-schema.test.ts`](../../server/test/rules-schema.test.ts): validates `rules` table, `matched_rule_id` FK (`ON DELETE SET NULL`), and priority ordering.
- [`server/test/rule-matcher.test.ts`](../../server/test/rule-matcher.test.ts): verifies string operators, safe regex fallback, amount sign/range matching, `ALL`/`ANY`, and priority tie-breaking.
- [`server/test/rule-backfill.test.ts`](../../server/test/rule-backfill.test.ts): verifies batched backfills, protection of `category_source = 'user'`, explicit `overwriteManual`, and `rule.backfill.completed` emission.
- [`server/test/rules-api.test.ts`](../../server/test/rules-api.test.ts): verifies REST endpoints, validation, reordering, and backfill enqueueing.

## References & Related Artifacts

- [`server/migrations/00000000000002-create-rules-and-matched-rule-id.ts`](../../server/migrations/00000000000002-create-rules-and-matched-rule-id.ts)
- [`server/services/rules/matcher.ts`](../../server/services/rules/matcher.ts)
- [`server/services/rules/rule.service.ts`](../../server/services/rules/rule.service.ts)
- [`server/services/jobs/rule-backfill.worker.ts`](../../server/services/jobs/rule-backfill.worker.ts)
- [`client/src/app/components/dashboard/rules-dialog.component.ts`](../../client/src/app/components/dashboard/rules-dialog.component.ts)
