import { QueryInterface } from 'sequelize';

/**
 * Baseline schema migration matching all Sequelize models as of PR #24.
 * Written idempotently (CREATE TABLE/INDEX IF NOT EXISTS + ADD COLUMN IF NOT EXISTS)
 * so it can safely baseline both fresh databases and existing databases previously
 * managed by sequelize.sync().
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const { sequelize } = queryInterface;

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "users" (
      "id" UUID PRIMARY KEY,
      "first_name" VARCHAR(100) NOT NULL,
      "last_name" VARCHAR(100) NOT NULL,
      "phone" VARCHAR(32) NOT NULL UNIQUE,
      "email" VARCHAR(255) NOT NULL UNIQUE,
      "password" VARCHAR(255),
      "passkey_credential_id" VARCHAR(512) UNIQUE,
      "passkey_public_key" TEXT,
      "passkey_algorithm" INTEGER,
      "passkey_counter" INTEGER NOT NULL DEFAULT 0,
      "passkey_transports" JSONB,
      "passkey_created_at" TIMESTAMPTZ,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Ensure passkey columns exist on pre-existing users tables
  await sequelize.query(`
    ALTER TABLE "users"
      ADD COLUMN IF NOT EXISTS "passkey_credential_id" VARCHAR(512) UNIQUE,
      ADD COLUMN IF NOT EXISTS "passkey_public_key" TEXT,
      ADD COLUMN IF NOT EXISTS "passkey_algorithm" INTEGER,
      ADD COLUMN IF NOT EXISTS "passkey_counter" INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS "passkey_transports" JSONB,
      ADD COLUMN IF NOT EXISTS "passkey_created_at" TIMESTAMPTZ;
  `);

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "enrollments" (
      "id" UUID PRIMARY KEY,
      "enrollment_id" VARCHAR(255) NOT NULL UNIQUE,
      "access_token" TEXT NOT NULL,
      "institution_name" VARCHAR(255),
      "sync_cursor" VARCHAR(255),
      "user_id" UUID REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS "enrollments_enrollment_id" ON "enrollments" ("enrollment_id");
    CREATE INDEX IF NOT EXISTS "enrollments_user_id" ON "enrollments" ("user_id");
  `);

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "accounts" (
      "id" UUID PRIMARY KEY,
      "account_id" VARCHAR(255) NOT NULL UNIQUE,
      "enrollment_id" VARCHAR(255) NOT NULL REFERENCES "enrollments"("enrollment_id") ON DELETE CASCADE ON UPDATE CASCADE,
      "user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "name" VARCHAR(255),
      "last_four" VARCHAR(4),
      "type" VARCHAR(255),
      "subtype" VARCHAR(255),
      "institution_name" VARCHAR(255),
      "balance" DECIMAL(12, 2) DEFAULT 0,
      "sync_cursor" VARCHAR(255),
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS "accounts_user_id" ON "accounts" ("user_id");
    CREATE INDEX IF NOT EXISTS "accounts_enrollment_id" ON "accounts" ("enrollment_id");
  `);

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "transactions" (
      "id" UUID PRIMARY KEY,
      "transaction_id" VARCHAR(255) NOT NULL UNIQUE,
      "account_id" VARCHAR(255) NOT NULL,
      "enrollment_id" VARCHAR(255) NOT NULL REFERENCES "enrollments"("enrollment_id") ON DELETE CASCADE ON UPDATE CASCADE,
      "user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "date" VARCHAR(10) NOT NULL,
      "description" VARCHAR(255) NOT NULL,
      "raw_description" VARCHAR(255),
      "plaid_merchant_name" VARCHAR(255),
      "amount" DECIMAL(12, 2) NOT NULL DEFAULT 0,
      "category" VARCHAR(255) DEFAULT 'Other',
      "plaid_category" VARCHAR(255),
      "plaid_detailed_category" VARCHAR(255),
      "location" JSONB,
      "pending" BOOLEAN NOT NULL DEFAULT false,
      "category_source" VARCHAR(16) NOT NULL DEFAULT 'plaid',
      "description_source" VARCHAR(16) NOT NULL DEFAULT 'plaid',
      "account_name" VARCHAR(255),
      "institution_name" VARCHAR(255),
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS "transactions_user_id" ON "transactions" ("user_id");
    CREATE INDEX IF NOT EXISTS "transactions_account_id" ON "transactions" ("account_id");
    CREATE INDEX IF NOT EXISTS "transactions_enrollment_id" ON "transactions" ("enrollment_id");
    CREATE INDEX IF NOT EXISTS "transactions_date" ON "transactions" ("date");
  `);

  // Ensure raw Plaid, provenance, and pending columns exist on pre-existing transactions tables
  await sequelize.query(`
    ALTER TABLE "transactions"
      ADD COLUMN IF NOT EXISTS "raw_description" VARCHAR(255),
      ADD COLUMN IF NOT EXISTS "plaid_merchant_name" VARCHAR(255),
      ADD COLUMN IF NOT EXISTS "plaid_category" VARCHAR(255),
      ADD COLUMN IF NOT EXISTS "plaid_detailed_category" VARCHAR(255),
      ADD COLUMN IF NOT EXISTS "location" JSONB,
      ADD COLUMN IF NOT EXISTS "pending" BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "category_source" VARCHAR(16) NOT NULL DEFAULT 'plaid',
      ADD COLUMN IF NOT EXISTS "description_source" VARCHAR(16) NOT NULL DEFAULT 'plaid';
  `);

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "push_subscriptions" (
      "id" UUID PRIMARY KEY,
      "user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "endpoint" TEXT NOT NULL UNIQUE,
      "p256dh" TEXT NOT NULL,
      "auth" TEXT NOT NULL,
      "expiration_time" BIGINT,
      "user_agent" VARCHAR(512),
      "last_used_at" TIMESTAMPTZ,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS "push_subscriptions_user_id" ON "push_subscriptions" ("user_id");
  `);

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "outbox_events" (
      "id" UUID PRIMARY KEY,
      "event_type" VARCHAR(255) NOT NULL,
      "payload" JSONB NOT NULL DEFAULT '{}'::jsonb,
      "priority" INTEGER,
      "published_at" TIMESTAMPTZ,
      "attempts" INTEGER NOT NULL DEFAULT 0,
      "last_error" TEXT,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS "outbox_events_published_at" ON "outbox_events" ("published_at");
    CREATE INDEX IF NOT EXISTS "outbox_events_event_type" ON "outbox_events" ("event_type");
    CREATE INDEX IF NOT EXISTS "outbox_events_created_at" ON "outbox_events" ("created_at");
  `);
}

export async function down({
  context: queryInterface,
}: {
  context: QueryInterface;
}): Promise<void> {
  const { sequelize } = queryInterface;

  await sequelize.query(`
    DROP TABLE IF EXISTS "outbox_events" CASCADE;
    DROP TABLE IF EXISTS "push_subscriptions" CASCADE;
    DROP TABLE IF EXISTS "transactions" CASCADE;
    DROP TABLE IF EXISTS "accounts" CASCADE;
    DROP TABLE IF EXISTS "enrollments" CASCADE;
    DROP TABLE IF EXISTS "users" CASCADE;
  `);
}
