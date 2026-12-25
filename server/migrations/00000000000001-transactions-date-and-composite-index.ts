import { QueryInterface } from 'sequelize';

/**
 * 1. Safely convert transactions.date from VARCHAR(10) to native PostgreSQL DATE.
 * 2. Replace redundant standalone user_id and date indexes with a composite
 *    (user_id, date DESC, id DESC) index that serves user lookups, date ranges,
 *    and keyset cursor pagination without an in-memory sort.
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const { sequelize } = queryInterface;

  // Check current column data_type so the migration is safe if already DATE
  const [colInfo] = (await sequelize.query(`
    SELECT data_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'transactions'
      AND column_name = 'date';
  `)) as [Array<{ data_type: string }>, unknown];

  const currentType = colInfo[0]?.data_type;
  if (currentType && currentType !== 'date') {
    // Normalize trimmed ISO strings (e.g. '2026-12-24T00:00:00Z' -> '2026-12-24')
    await sequelize.query(`
      UPDATE "transactions"
      SET "date" = LEFT(BTRIM("date"), 10)
      WHERE "date" IS NOT NULL
        AND "date" <> LEFT(BTRIM("date"), 10)
        AND LEFT(BTRIM("date"), 10) ~ '^\\d{4}-\\d{2}-\\d{2}$';
    `);

    // Fail loudly before ALTER if any malformed date strings remain
    const [invalidRows] = (await sequelize.query(`
      SELECT COUNT(*)::int AS cnt
      FROM "transactions"
      WHERE "date" IS NULL OR "date" !~ '^\\d{4}-\\d{2}-\\d{2}$';
    `)) as [Array<{ cnt: number }>, unknown];

    if ((invalidRows[0]?.cnt || 0) > 0) {
      throw new Error(
        `Cannot convert transactions.date to DATE: found ${invalidRows[0].cnt} malformed date value(s).`
      );
    }

    await sequelize.query(`
      ALTER TABLE "transactions"
      ALTER COLUMN "date" TYPE DATE
      USING "date"::date;
    `);
  }

  // Drop redundant standalone single-column indexes (leading column user_id is covered by the composite index)
  await sequelize.query(`
    DROP INDEX IF EXISTS "transactions_user_id";
    DROP INDEX IF EXISTS "transactions_date";
  `);

  // Composite B-tree index supporting user_id filters, date ranges, and (date DESC, id DESC) keyset pagination
  await sequelize.query(`
    CREATE INDEX IF NOT EXISTS "transactions_user_id_date_id_idx"
    ON "transactions" ("user_id", "date" DESC, "id" DESC);
  `);
}

export async function down({
  context: queryInterface,
}: {
  context: QueryInterface;
}): Promise<void> {
  const { sequelize } = queryInterface;

  await sequelize.query(`
    DROP INDEX IF EXISTS "transactions_user_id_date_id_idx";
  `);

  await sequelize.query(`
    ALTER TABLE "transactions"
    ALTER COLUMN "date" TYPE VARCHAR(10)
    USING to_char("date", 'YYYY-MM-DD');
  `);

  await sequelize.query(`
    CREATE INDEX IF NOT EXISTS "transactions_user_id" ON "transactions" ("user_id");
    CREATE INDEX IF NOT EXISTS "transactions_date" ON "transactions" ("date");
  `);
}
