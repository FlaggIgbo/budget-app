import { Op, QueryTypes } from 'sequelize';
import db = require('../../models');
import { isBudgetableCategory } from '../categorization/categories';
import {
  addMonths,
  computeMonthlyBudgetSnapshot,
  endOfMonth,
  getCurrentDateInTimeZone,
  listMonthsBetween,
  MonthlyBudgetSnapshot,
  normalizeIanaTimeZone,
  normalizeMonthKey,
  toYearMonth,
} from './budget.calculator';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Best-effort persistence of a user's IANA timezone when observed on API calls
 * (e.g. `?tz=America/Chicago`), allowing background workers (sync, backfills)
 * to evaluate current-month budget boundaries in the user's local timezone.
 */
export async function rememberUserTimeZone(
  userId: string,
  timeZone?: unknown
): Promise<string | null> {
  const normalized = normalizeIanaTimeZone(timeZone);
  if (!normalized || !userId || !UUID_RE.test(userId)) {
    return normalized;
  }
  try {
    await db.sequelize.query(
      `
      UPDATE "users"
      SET "time_zone" = :timeZone,
          "updated_at" = NOW()
      WHERE "id" = :userId
        AND "time_zone" IS DISTINCT FROM :timeZone
      `,
      {
        replacements: { userId, timeZone: normalized },
        type: QueryTypes.UPDATE,
      }
    );
  } catch {
    // Non-fatal: unit tests or read-only contexts still proceed with normalized tz
  }
  return normalized;
}

/**
 * Resolves the effective IANA timezone for a user: prefers an explicit valid override
 * (persisting it opportunistically), then falls back to `users.time_zone`, then undefined (UTC).
 */
export async function resolveUserTimeZone(
  userId: string,
  explicitTimeZone?: unknown
): Promise<string | undefined> {
  const normalizedExplicit = normalizeIanaTimeZone(explicitTimeZone);
  if (normalizedExplicit) {
    await rememberUserTimeZone(userId, normalizedExplicit);
    return normalizedExplicit;
  }
  if (!userId || !UUID_RE.test(userId)) {
    return undefined;
  }
  try {
    const user = await db.User.findByPk(userId, { attributes: ['timeZone'] });
    return normalizeIanaTimeZone(user?.timeZone) ?? undefined;
  } catch {
    return undefined;
  }
}

export interface UpsertBudgetDefaultInput {
  category: string;
  amount: number;
  startMonth?: string;
  timeZone?: string;
}

export interface UpsertBudgetMonthOverrideInput {
  category: string;
  month: string;
  amount: number;
}

export function validateBudgetAmount(amount: unknown): number {
  const num = typeof amount === 'string' ? Number(amount) : amount;
  if (typeof num !== 'number' || !Number.isFinite(num) || num < 0) {
    throw new Error('Budget amount must be a non-negative number');
  }
  return Math.round(num * 100) / 100;
}

export function validateBudgetCategory(category: unknown): string {
  if (!isBudgetableCategory(category)) {
    throw new Error(
      `Invalid budget category: ${String(category)}. Must be a canonical spending category (excluding Income and Transfer).`
    );
  }
  return category;
}

/**
 * Computes the monthly budget snapshot for a user, including global leftovers-only
 * rollover from each category's earliest active month through `monthStr`.
 */
export async function getMonthlyBudget(
  userId: string,
  monthStr?: string,
  options: {
    timeZone?: string;
    now?: Date;
    excludePending?: boolean;
    persistTimeZone?: boolean;
  } = {}
): Promise<MonthlyBudgetSnapshot> {
  if (options.timeZone && options.persistTimeZone !== false) {
    await rememberUserTimeZone(userId, options.timeZone);
  }
  const now = options.now ?? new Date();
  const today = getCurrentDateInTimeZone(options.timeZone, now);
  const targetMonthKey = monthStr ? normalizeMonthKey(monthStr) : today.monthKey;
  const targetMonthEnd = endOfMonth(targetMonthKey);

  const [defaultRows, monthRows] = await Promise.all([
    db.BudgetDefault.findAll({
      where: { userId },
      order: [['category', 'ASC']],
    }),
    db.BudgetMonth.findAll({
      where: {
        userId,
        month: { [Op.lte]: targetMonthKey },
      },
      order: [
        ['month', 'ASC'],
        ['category', 'ASC'],
      ],
    }),
  ]);

  let earliestStartMonth = targetMonthKey;
  const defaults = defaultRows.map(
    (row: { category: string; amount: string | number; startMonth: string }) => {
      const startMonth = normalizeMonthKey(row.startMonth);
      if (startMonth < earliestStartMonth) {
        earliestStartMonth = startMonth;
      }
      return {
        category: row.category,
        amount: parseFloat(String(row.amount)) || 0,
        startMonth,
      };
    }
  );

  const monthOverrides = monthRows.map(
    (row: { category: string; month: string; amount: string | number; isOverride: boolean }) => {
      const month = normalizeMonthKey(row.month);
      if (month < earliestStartMonth) {
        earliestStartMonth = month;
      }
      return {
        category: row.category,
        month,
        amount: parseFloat(String(row.amount)) || 0,
        isOverride: Boolean(row.isOverride),
      };
    }
  );

  const pendingClause = options.excludePending ? 'AND "pending" = FALSE' : '';

  // Single SQL aggregation over all non-Transfer, non-Income transactions in the rollover window
  const spendRows = (await db.sequelize.query(
    `
    SELECT
      TO_CHAR(DATE_TRUNC('month', "date"), 'YYYY-MM-01') AS "month",
      COALESCE(NULLIF("category", ''), 'Other') AS "category",
      COALESCE(SUM(-"amount"), 0) AS "netSpent"
    FROM "transactions"
    WHERE "user_id" = :userId
      AND "date" >= :earliestStartMonth
      AND "date" <= :targetMonthEnd
      ${pendingClause}
      AND COALESCE(NULLIF("category", ''), 'Other') NOT IN ('Income', 'Transfer')
    GROUP BY DATE_TRUNC('month', "date"), COALESCE(NULLIF("category", ''), 'Other')
    `,
    {
      replacements: {
        userId,
        earliestStartMonth,
        targetMonthEnd,
      },
      type: QueryTypes.SELECT,
    }
  )) as Array<{ month: string; category: string; netSpent: string }>;

  const monthlySpend = spendRows.map((row) => ({
    month: row.month,
    category: row.category,
    netSpent: parseFloat(row.netSpent) || 0,
  }));

  return computeMonthlyBudgetSnapshot({
    targetMonth: targetMonthKey,
    defaults,
    monthOverrides,
    monthlySpend,
    now,
    timeZone: options.timeZone,
  });
}

/**
 * Freezes prior calendar months (before `currentMonthKey`) into `budget_months`
 * with `is_override = false` so editing or deleting a recurring default never
 * retroactively mutates historical rollovers.
 */
async function freezePriorMonths(
  userId: string,
  category: string,
  startMonth: string,
  currentMonthKey: string,
  priorAmount: number,
  transaction: unknown
): Promise<void> {
  const prevMonthKey = addMonths(currentMonthKey, -1);
  const monthsToFreeze = listMonthsBetween(startMonth, prevMonthKey);
  if (monthsToFreeze.length === 0) {
    return;
  }

  const existingRows = await db.BudgetMonth.findAll({
    where: {
      userId,
      category,
      month: { [Op.in]: monthsToFreeze },
    },
    attributes: ['month'],
    transaction,
  });

  const existingSet = new Set<string>(
    existingRows.map((r: { month: string }) => normalizeMonthKey(r.month))
  );

  const rowsToInsert = monthsToFreeze
    .filter((m) => !existingSet.has(m))
    .map((m) => ({
      userId,
      category,
      month: m,
      amount: priorAmount,
      isOverride: false,
    }));

  if (rowsToInsert.length > 0) {
    await db.BudgetMonth.bulkCreate(rowsToInsert, {
      ignoreDuplicates: true,
      transaction,
    });
  }
}

/**
 * Creates or updates a recurring monthly budget default for a category.
 * If updating an existing default, prior months are frozen at the old amount first.
 */
export async function upsertBudgetDefault(userId: string, input: UpsertBudgetDefaultInput) {
  const category = validateBudgetCategory(input.category);
  const amount = validateBudgetAmount(input.amount);
  if (input.timeZone) {
    await rememberUserTimeZone(userId, input.timeZone);
  }
  const today = getCurrentDateInTimeZone(input.timeZone);
  const effectiveStartMonth = input.startMonth
    ? normalizeMonthKey(input.startMonth)
    : today.monthKey;

  return await db.sequelize.transaction(async (transaction) => {
    const existing = await db.BudgetDefault.findOne({
      where: { userId, category },
      transaction,
    });

    if (existing) {
      const oldAmount = parseFloat(String(existing.amount)) || 0;
      if (oldAmount !== amount) {
        await freezePriorMonths(
          userId,
          category,
          normalizeMonthKey(existing.startMonth),
          today.monthKey,
          oldAmount,
          transaction
        );
      }

      existing.amount = amount;
      await existing.save({ transaction });
      return {
        category: existing.category,
        amount: parseFloat(String(existing.amount)),
        startMonth: toYearMonth(existing.startMonth),
      };
    }

    const created = await db.BudgetDefault.create(
      {
        userId,
        category,
        amount,
        startMonth: effectiveStartMonth,
      },
      { transaction }
    );

    return {
      category: created.category,
      amount: parseFloat(String(created.amount)),
      startMonth: toYearMonth(created.startMonth),
    };
  });
}

/**
 * Deletes a recurring budget default for a category while preserving past history.
 */
export async function deleteBudgetDefault(
  userId: string,
  categoryInput: string,
  options: { timeZone?: string } = {}
): Promise<boolean> {
  const category = validateBudgetCategory(categoryInput);
  if (options.timeZone) {
    await rememberUserTimeZone(userId, options.timeZone);
  }
  const today = getCurrentDateInTimeZone(options.timeZone);

  return await db.sequelize.transaction(async (transaction) => {
    const existing = await db.BudgetDefault.findOne({
      where: { userId, category },
      transaction,
    });

    if (!existing) {
      return false;
    }

    const oldAmount = parseFloat(String(existing.amount)) || 0;
    await freezePriorMonths(
      userId,
      category,
      normalizeMonthKey(existing.startMonth),
      today.monthKey,
      oldAmount,
      transaction
    );

    await existing.destroy({ transaction });
    return true;
  });
}

/**
 * Creates or updates a single-month budget override (e.g. bumping February spending).
 */
export async function upsertBudgetMonthOverride(
  userId: string,
  input: UpsertBudgetMonthOverrideInput
) {
  const category = validateBudgetCategory(input.category);
  const monthKey = normalizeMonthKey(input.month);
  const amount = validateBudgetAmount(input.amount);

  const [row, created] = await db.BudgetMonth.findOrCreate({
    where: { userId, category, month: monthKey },
    defaults: {
      userId,
      category,
      month: monthKey,
      amount,
      isOverride: true,
    },
  });

  if (!created) {
    row.amount = amount;
    row.isOverride = true;
    await row.save();
  }

  return {
    category: row.category,
    month: toYearMonth(row.month),
    amount: parseFloat(String(row.amount)),
    isOverride: Boolean(row.isOverride),
  };
}

/**
 * Removes a single-month override so that month falls back to `budget_defaults`.
 */
export async function deleteBudgetMonthOverride(
  userId: string,
  categoryInput: string,
  monthStr: string
): Promise<boolean> {
  const category = validateBudgetCategory(categoryInput);
  const monthKey = normalizeMonthKey(monthStr);

  const deletedCount = await db.BudgetMonth.destroy({
    where: {
      userId,
      category,
      month: monthKey,
      isOverride: true,
    },
  });

  return deletedCount > 0;
}
