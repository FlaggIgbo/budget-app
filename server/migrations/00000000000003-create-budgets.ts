import { QueryInterface } from 'sequelize';

/**
 * 1. Create `budget_defaults` for recurring monthly category targets and rollover start boundaries.
 * 2. Create `budget_months` for per-month overrides and frozen historical target snapshots.
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const { sequelize } = queryInterface;

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "budget_defaults" (
      "id" UUID PRIMARY KEY,
      "user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "category" VARCHAR(64) NOT NULL,
      "amount" DECIMAL(12, 2) NOT NULL,
      "start_month" DATE NOT NULL,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT "budget_defaults_amount_non_negative" CHECK ("amount" >= 0),
      CONSTRAINT "budget_defaults_budgetable_category" CHECK ("category" NOT IN ('Income', 'Transfer')),
      CONSTRAINT "budget_defaults_start_month_first_day" CHECK (EXTRACT(DAY FROM "start_month") = 1)
    );
  `);

  await sequelize.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS "budget_defaults_user_id_category_uidx"
    ON "budget_defaults" ("user_id", "category");
  `);

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "budget_months" (
      "id" UUID PRIMARY KEY,
      "user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "category" VARCHAR(64) NOT NULL,
      "month" DATE NOT NULL,
      "amount" DECIMAL(12, 2) NOT NULL,
      "is_override" BOOLEAN NOT NULL DEFAULT TRUE,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT "budget_months_amount_non_negative" CHECK ("amount" >= 0),
      CONSTRAINT "budget_months_budgetable_category" CHECK ("category" NOT IN ('Income', 'Transfer')),
      CONSTRAINT "budget_months_month_first_day" CHECK (EXTRACT(DAY FROM "month") = 1)
    );
  `);

  await sequelize.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS "budget_months_user_id_category_month_uidx"
    ON "budget_months" ("user_id", "category", "month");
  `);

  await sequelize.query(`
    CREATE INDEX IF NOT EXISTS "budget_months_user_id_month_idx"
    ON "budget_months" ("user_id", "month");
  `);
}

export async function down({
  context: queryInterface,
}: {
  context: QueryInterface;
}): Promise<void> {
  const { sequelize } = queryInterface;

  await sequelize.query(`DROP TABLE IF EXISTS "budget_months";`);
  await sequelize.query(`DROP TABLE IF EXISTS "budget_defaults";`);
}
