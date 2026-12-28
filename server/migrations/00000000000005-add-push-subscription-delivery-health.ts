import { QueryInterface } from 'sequelize';

/**
 * Adds delivery-health columns to `push_subscriptions`.
 *
 * Why: a permanent push failure other than 404/410 (notably `403 VAPID key mismatch` after a
 * key rotation, or `400` for a malformed payload) was classified as `failed` and then dropped
 * by the consumer. The row stayed in the table looking perfectly healthy, so a broken device
 * was indistinguishable from a working one.
 *
 * `failure_count` lets `sendToSubscription()` prune a device only after repeated permanent
 * failures instead of on the first 403 — a single 403 usually means the *server* keys are
 * wrong, and deleting every device in that case would silently unsubscribe the whole user
 * base.
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const { sequelize } = queryInterface;

  await sequelize.query(`
    ALTER TABLE "push_subscriptions"
      ADD COLUMN IF NOT EXISTS "last_error" VARCHAR(512),
      ADD COLUMN IF NOT EXISTS "last_error_at" TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS "failure_count" INTEGER NOT NULL DEFAULT 0;
  `);
}

export async function down({
  context: queryInterface,
}: {
  context: QueryInterface;
}): Promise<void> {
  const { sequelize } = queryInterface;

  await sequelize.query(`
    ALTER TABLE "push_subscriptions"
      DROP COLUMN IF EXISTS "last_error",
      DROP COLUMN IF EXISTS "last_error_at",
      DROP COLUMN IF EXISTS "failure_count";
  `);
}
