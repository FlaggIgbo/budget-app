import { QueryInterface } from 'sequelize';

/**
 * 1. Create the `rules` table for user-defined deterministic transaction rules.
 * 2. Add `matched_rule_id` foreign key reference to `transactions` table.
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const { sequelize } = queryInterface;

  // 1. Create rules table
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "rules" (
      "id" UUID PRIMARY KEY,
      "user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "name" VARCHAR(255) NOT NULL,
      "priority" INTEGER NOT NULL DEFAULT 0,
      "match_type" VARCHAR(8) NOT NULL DEFAULT 'ALL',
      "conditions" JSONB NOT NULL DEFAULT '[]'::jsonb,
      "action" JSONB NOT NULL,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Index for user rules ordered by priority
  await sequelize.query(`
    CREATE INDEX IF NOT EXISTS "rules_user_id_priority_idx"
    ON "rules" ("user_id", "priority" ASC);
  `);

  // 2. Add matched_rule_id to transactions table
  await sequelize.query(`
    ALTER TABLE "transactions"
      ADD COLUMN IF NOT EXISTS "matched_rule_id" UUID REFERENCES "rules"("id") ON DELETE SET NULL;
  `);

  await sequelize.query(`
    CREATE INDEX IF NOT EXISTS "transactions_matched_rule_id"
    ON "transactions" ("matched_rule_id");
  `);
}

export async function down({
  context: queryInterface,
}: {
  context: QueryInterface;
}): Promise<void> {
  const { sequelize } = queryInterface;

  await sequelize.query(`
    DROP INDEX IF EXISTS "transactions_matched_rule_id";
  `);

  await sequelize.query(`
    ALTER TABLE "transactions"
      DROP COLUMN IF EXISTS "matched_rule_id";
  `);

  await sequelize.query(`
    DROP TABLE IF EXISTS "rules";
  `);
}
