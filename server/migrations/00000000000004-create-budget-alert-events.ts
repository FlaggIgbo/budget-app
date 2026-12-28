import { QueryInterface } from 'sequelize';

/**
 * Creates `budget_alert_events`: the durable once-per-(user, category, month, threshold)
 * ledger that makes budget threshold push alerts idempotent.
 *
 * The unique index is the authority for "one alert per threshold per month": the
 * alert evaluator inserts with `ON CONFLICT DO NOTHING RETURNING id` inside the same
 * transaction that writes the `outbox_events` row, so concurrent or repeated syncs
 * can never emit a duplicate alert. Redis TTL dedupe in the push worker remains a
 * second, best-effort delivery guard on top of this.
 *
 * NOTE: the `threshold` CHECK values are the category-scope thresholds declared in
 * `server/services/notifications/notification.types.ts` (BUDGET_ALERT_RULES). Adding a
 * tier means adding a rule there and a migration that widens this constraint.
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const { sequelize } = queryInterface;

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "budget_alert_events" (
      "id" UUID PRIMARY KEY,
      "user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "category" VARCHAR(64) NOT NULL,
      "month" DATE NOT NULL,
      "threshold" INTEGER NOT NULL,
      "net_spent" DECIMAL(12, 2) NOT NULL DEFAULT 0,
      "total_available" DECIMAL(12, 2) NOT NULL DEFAULT 0,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT "budget_alert_events_threshold_supported" CHECK ("threshold" IN (80, 100)),
      CONSTRAINT "budget_alert_events_budgetable_category" CHECK ("category" NOT IN ('Income', 'Transfer')),
      CONSTRAINT "budget_alert_events_month_first_day" CHECK (EXTRACT(DAY FROM "month") = 1)
    );
  `);

  await sequelize.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS "budget_alert_events_user_id_category_month_threshold_uidx"
    ON "budget_alert_events" ("user_id", "category", "month", "threshold");
  `);
}

export async function down({
  context: queryInterface,
}: {
  context: QueryInterface;
}): Promise<void> {
  const { sequelize } = queryInterface;

  await sequelize.query(`DROP TABLE IF EXISTS "budget_alert_events";`);
}
