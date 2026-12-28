import { QueryInterface } from 'sequelize';

/**
 * Adds a nullable IANA `time_zone` column to `users` so background budget-alert
 * evaluations (Plaid webhook syncs, rule backfills) resolve month boundaries in
 * the user's local timezone rather than prematurely rolling over at UTC midnight.
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const { sequelize } = queryInterface;

  await sequelize.query(`
    ALTER TABLE "users"
    ADD COLUMN IF NOT EXISTS "time_zone" VARCHAR(64);
  `);
}

export async function down({
  context: queryInterface,
}: {
  context: QueryInterface;
}): Promise<void> {
  const { sequelize } = queryInterface;

  await sequelize.query(`
    ALTER TABLE "users"
    DROP COLUMN IF EXISTS "time_zone";
  `);
}
