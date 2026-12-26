# [ADR-0007] Canonical Transaction Categorization, Merchant Cleaning, and Sync Edit Protection

## Metadata

- **Status**: Accepted
- **Date**: 2026-12-25
- **Related PRs**: PR #24 (`feat/tx-categories-1-schema`), PR #25 (`feat/tx-categories-2-engine`), PR #26 (`feat/tx-categories-3-plaid-sync`), PR #27 (`feat/tx-categories-4-api`), PR #28 (`feat/tx-categories-5-client`)
- **Deciders**: Engineering Team
- **Consulted**: Frontend, Backend
- **Informed**: Engineering Team

---

## Context & Problem Statement

As designed in Part 1 of the **Budgets and Rules Engine** specification, transaction categories and merchant labels did not persist reliably, undermining any downstream rules or budgeting math:

1. **Ephemeral UI edits:** `TransactionDetailDialogComponent` stored category overrides only in `DashboardComponent`'s in-memory `categoryOverrides` map; no backend endpoint existed to persist edits.
2. **Plaid sync overwrites:** `sync.worker.ts` upserted by `transaction_id` and unconditionally overwrote `category` and `description` with Plaid values on every sync (e.g., pending-to-posted transitions).
3. **Client/server category drift:** The backend produced Plaid-style strings (`Food And Drink`, `Transfer Out`) while the Angular UI maintained a separate list (`Food & Drink`, `Transfer`), splitting exact-string totals into separate buckets.
4. **Noisy bank descriptions:** Raw strings like `TST* NOMANS LIC NY`, `SQ *BLUE BOTTLE`, and `AMZN Mktp US*...` fragmented identical merchants across reports.

## Decision Drivers

- Ensure manual user edits (`category` and `description`) survive both page reloads and subsequent Plaid transaction updates.
- Maintain a single canonical category taxonomy across PostgreSQL, Express APIs, and the Angular UI.
- Preserve raw Plaid metadata for auditing, rule matching, and future re-categorization without losing cleaned user-facing fields.
- Keep the categorization engine as an in-repo service module rather than a separate repository/deployment.

## Considered Options

- **Option 1: User-created custom categories in v1 + external categorization microservice.**
  - _Pros:_ Maximum user flexibility; isolated deployment.
  - _Cons:_ Complicates budget validation, cross-client consistency, and deployment topology before core budgeting works.
- **Option 2: Fixed canonical category enum served via API + in-repo deterministic categorization module + raw Plaid provenance columns with `category_source` / `description_source` precedence.**
  - _Pros:_ Zero taxonomy drift between server and client; deterministic, testable cleaning/mapping; lossless Plaid provenance; clear authority order (`user > rule > plaid`).
  - _Cons:_ Custom user-defined categories are deferred to a future iteration.

## Decision Outcome

Chosen Option: **Option 2**, implemented across five coordinated layers:

1. **Single Canonical Category Taxonomy (`server/services/categorization/categories.ts`, `GET /api/bank/categories`):**
   - Defined `CANONICAL_CATEGORIES` (14 categories: `Food & Drink`, `Groceries`, `Shopping`, `Transportation`, `Travel`, `Bills & Utilities`, `Housing`, `Entertainment`, `Club`, `Healthcare`, `Personal Care`, `Income`, `Transfer`, `Other`).
   - Added `mapPlaidCategoryToCanonical(plaidPrimary, plaidDetailed)` prioritizing `personal_finance_category.detailed` (e.g., `FOOD_AND_DRINK_GROCERIES` -> `Groceries`, `ENTERTAINMENT_NIGHTLIFE` -> `Club`, `LOAN_PAYMENTS_CREDIT_CARD_PAYMENT` -> `Transfer`), then `primary`, then legacy aliases.
   - Exposed `GET /api/bank/categories` so the Angular client loads the canonical list from the API instead of hardcoding divergent labels.
2. **Plaid Provenance & Source Tracking (`Transaction.ts`, `plaid.adapter.ts`):**
   - Extended `transactions` with `raw_description`, `plaid_merchant_name`, `plaid_category`, `plaid_detailed_category`, `location` (`JSONB`), `pending` (`BOOLEAN`), `category_source`, and `description_source` (`'plaid' | 'rule' | 'user'`).
   - Updated `plaid.adapter.ts` (`normalizeTransaction`) to extract Plaid `location` and `personal_finance_category.primary` / `detailed` cleanly.
3. **In-Repo Deterministic Categorization & Merchant Cleaner (`server/services/categorization/`):**
   - `merchant-cleaner.ts` (`cleanMerchantDescription`) normalizes known merchant aliases (`AMZN Mktp US` -> `Amazon`), strips processor prefixes (`TST*`, `SQ *`, `SP `, `PAYPAL *`, `STRIPE *`, `TOAST *`, `DD *`, `DOORDASH *`, `UBER *`, `POS DEBIT`, `CHECKCARD`, `ACH`), strips trailing order codes / store numbers / neighborhood+state suffixes (`NOMANS LIC NY` -> `Nomans`), and converts all-caps strings to Title Case while preserving acronyms (`NYC`, `CVS`, `UPS`, etc.).
   - `rules.ts` evaluates repo-defined deterministic rules (including location-aware rules such as `Refuge` in `brooklyn` -> `Club`) after user rules and before Plaid fallback.
4. **Edit Persistence & Sync Protection (`bank.service.ts`, `sync.worker.ts`, `transaction-schema.ts`):**
   - Added `PATCH /api/bank/transactions/:transactionId` validating canonical categories and trimmed descriptions (1–255 chars), setting `categorySource = 'user'` / `descriptionSource = 'user'`, and rejecting edits on `pending` rows with HTTP `409 Conflict`.
   - `sync.worker.ts` pre-fetches existing rows before upserting and preserves existing `category` / `description` whenever `categorySource === 'user'` or `descriptionSource === 'user'`.
   - `backfillLegacyTransactions` idempotently populates provenance and canonical categories for pre-existing rows on startup without touching `user`-sourced fields.

## Consequences

### Positive Impacts

- Manual transaction edits persist in PostgreSQL and are immune to subsequent Plaid syncs and pending-to-posted transitions.
- Category totals across Dashboard, Transactions, Rules, and Budgets share exact canonical category names.
- Original bank strings and Plaid categories remain intact in `raw_description`, `plaid_category`, and `plaid_detailed_category`.

### Negative Impacts / Trade-offs

- Users cannot add arbitrary custom category names in v1; adding a new canonical category requires updating `CANONICAL_CATEGORIES` (and client `BUDGETABLE_CATEGORIES` for budgets).

## Validation & Benchmarks

- Unit & integration tests in [`server/test/categorization.test.ts`](../../server/test/categorization.test.ts) and [`server/test/bank.test.ts`](../../server/test/bank.test.ts) cover merchant prefix stripping, Plaid detailed/primary mapping, `PATCH /api/bank/transactions/:transactionId` (including 409 on pending rows), and sync preservation of `user` edits.
- Angular unit tests and Playwright E2E/screenshot baselines updated in PR #28.

## References & Related Artifacts

- [`server/services/categorization/categories.ts`](../../server/services/categorization/categories.ts)
- [`server/services/categorization/merchant-cleaner.ts`](../../server/services/categorization/merchant-cleaner.ts)
- [`server/services/categorization/rules.ts`](../../server/services/categorization/rules.ts)
- [`server/services/categorization/index.ts`](../../server/services/categorization/index.ts)
- [`server/services/banking/sync.worker.ts`](../../server/services/banking/sync.worker.ts)
- [`server/services/infrastructure/transaction-schema.ts`](../../server/services/infrastructure/transaction-schema.ts)
