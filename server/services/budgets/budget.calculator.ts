export interface BudgetDefaultRecord {
  category: string;
  amount: number;
  startMonth: string; // YYYY-MM-01
}

export interface BudgetMonthRecord {
  category: string;
  month: string; // YYYY-MM-01
  amount: number;
  isOverride: boolean;
}

export interface MonthlyCategorySpendRecord {
  month: string; // YYYY-MM-01
  category: string;
  /** Net spent in dollars: positive = net outflow, negative = net refund */
  netSpent: number;
}

export interface ComputeBudgetInput {
  /** Target month to compute, as YYYY-MM or YYYY-MM-01 */
  targetMonth: string;
  defaults: BudgetDefaultRecord[];
  monthOverrides: BudgetMonthRecord[];
  monthlySpend: MonthlyCategorySpendRecord[];
  /** Reference "now" for current-month daily pace calculations */
  now?: Date;
  /** IANA timezone (e.g. 'America/Chicago') for "today" boundary; defaults to UTC */
  timeZone?: string;
}

export interface CategoryBudgetStatus {
  category: string;
  target: number;
  carryOver: number;
  netSpent: number;
  available: number;
  isOverride: boolean;
  defaultTarget: number | null;
}

export interface UnbudgetedCategoryStatus {
  category: string;
  netSpent: number;
}

export interface MonthlyBudgetSummary {
  totalTarget: number;
  totalCarryOver: number;
  totalBudgeted: number;
  budgetedNetSpent: number;
  unbudgetedNetSpent: number;
  totalNetSpent: number;
  remainingBudget: number;
  daysLeft: number | null;
  dailyPace: number | null;
}

export interface MonthlyBudgetSnapshot {
  month: string; // YYYY-MM
  summary: MonthlyBudgetSummary;
  categories: CategoryBudgetStatus[];
  unbudgeted: UnbudgetedCategoryStatus[];
}

const MONTH_KEY_REGEX = /^(\d{4})-(\d{2})(?:-01)?$/;

export function toCents(amount: number): number {
  if (!Number.isFinite(amount)) {
    return 0;
  }
  return Math.round(amount * 100);
}

export function fromCents(cents: number): number {
  if (!Number.isFinite(cents) || cents === 0) {
    return 0;
  }
  return Math.round(cents) / 100;
}

/**
 * Validates and normalizes `YYYY-MM` or `YYYY-MM-01` into canonical `YYYY-MM-01`.
 */
export function normalizeMonthKey(input: string): string {
  if (typeof input !== 'string') {
    throw new Error('Month must be a string in YYYY-MM format');
  }
  const match = MONTH_KEY_REGEX.exec(input.trim());
  if (!match) {
    throw new Error(`Invalid month format: ${input}. Expected YYYY-MM`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    throw new Error(`Invalid month value: ${input}`);
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
}

export function toYearMonth(monthKey: string): string {
  return normalizeMonthKey(monthKey).slice(0, 7);
}

export function parseMonthParts(monthKey: string): { year: number; month: number } {
  const normalized = normalizeMonthKey(monthKey);
  return {
    year: Number(normalized.slice(0, 4)),
    month: Number(normalized.slice(5, 7)),
  };
}

export function addMonths(monthKey: string, delta: number): string {
  const { year, month } = parseMonthParts(monthKey);
  const totalMonths = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonth = (totalMonths % 12) + 1;
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-01`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function endOfMonth(monthKey: string): string {
  const { year, month } = parseMonthParts(monthKey);
  const lastDay = daysInMonth(year, month);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

export function listMonthsBetween(startMonthKey: string, endMonthKey: string): string[] {
  const start = normalizeMonthKey(startMonthKey);
  const end = normalizeMonthKey(endMonthKey);
  if (start > end) {
    return [];
  }
  const result: string[] = [];
  let cursor = start;
  while (cursor <= end) {
    result.push(cursor);
    cursor = addMonths(cursor, 1);
  }
  return result;
}

export function normalizeIanaTimeZone(timeZone?: unknown): string | null {
  if (!timeZone || typeof timeZone !== 'string') {
    return null;
  }
  const trimmed = timeZone.trim();
  if (!trimmed || trimmed.length > 64) {
    return null;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).format(new Date(0));
    return trimmed;
  } catch {
    return null;
  }
}

export function getCurrentDateInTimeZone(
  timeZone?: string,
  now: Date = new Date()
): { year: number; month: number; day: number; monthKey: string } {
  const effectiveTz = normalizeIanaTimeZone(timeZone) ?? 'UTC';

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: effectiveTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  const parts = formatter.formatToParts(now);
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? now.getUTCFullYear());
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? now.getUTCMonth() + 1);
  const day = Number(parts.find((p) => p.type === 'day')?.value ?? now.getUTCDate());
  const monthKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;

  return { year, month, day, monthKey };
}

/**
 * Computes a deterministic monthly budget snapshot with global leftovers-only rollover.
 *
 * Rules:
 * - Rollover applies to every budgeted category from its earliest active month.
 * - `carryOver(c, m) = max(0, available(c, m - 1))` (overspending does not carry over).
 * - `available(c, m) = target(c, m) + carryOver(c, m) - netSpent(c, m)`.
 * - `netSpent` may be negative (e.g. cross-month refund), which increases `available`.
 * - Unbudgeted spending in `targetMonth` reduces top-level `remainingBudget`.
 */
export function computeMonthlyBudgetSnapshot(input: ComputeBudgetInput): MonthlyBudgetSnapshot {
  const targetMonthKey = normalizeMonthKey(input.targetMonth);

  const defaultByCategory = new Map<string, { amountCents: number; startMonth: string }>();
  for (const def of input.defaults) {
    defaultByCategory.set(def.category, {
      amountCents: toCents(def.amount),
      startMonth: normalizeMonthKey(def.startMonth),
    });
  }

  // Map<category, Map<monthKey, { amountCents, isOverride }>>
  const monthRowsByCategory = new Map<
    string,
    Map<string, { amountCents: number; isOverride: boolean }>
  >();
  for (const row of input.monthOverrides) {
    const mKey = normalizeMonthKey(row.month);
    if (mKey > targetMonthKey) {
      continue;
    }
    let catMap = monthRowsByCategory.get(row.category);
    if (!catMap) {
      catMap = new Map();
      monthRowsByCategory.set(row.category, catMap);
    }
    catMap.set(mKey, {
      amountCents: toCents(row.amount),
      isOverride: Boolean(row.isOverride),
    });
  }

  // Map<monthKey, Map<category, netSpentCents>>
  const spendByMonth = new Map<string, Map<string, number>>();
  for (const row of input.monthlySpend) {
    const mKey = normalizeMonthKey(row.month);
    let catSpend = spendByMonth.get(mKey);
    if (!catSpend) {
      catSpend = new Map();
      spendByMonth.set(mKey, catSpend);
    }
    const prev = catSpend.get(row.category) ?? 0;
    catSpend.set(row.category, prev + toCents(row.netSpent));
  }

  // Collect all categories that have any budget default or month row <= targetMonthKey
  const allBudgetCategories = new Set<string>([
    ...defaultByCategory.keys(),
    ...monthRowsByCategory.keys(),
  ]);

  // Determine earliest active month across all budgeted categories
  let earliestMonthKey = targetMonthKey;
  const categoryStartMonth = new Map<string, string>();
  for (const category of allBudgetCategories) {
    const def = defaultByCategory.get(category);
    const monthRows = monthRowsByCategory.get(category);
    let start: string | null = def ? def.startMonth : null;
    if (monthRows) {
      for (const mKey of monthRows.keys()) {
        if (!start || mKey < start) {
          start = mKey;
        }
      }
    }
    if (start && start <= targetMonthKey) {
      categoryStartMonth.set(category, start);
      if (start < earliestMonthKey) {
        earliestMonthKey = start;
      }
    }
  }

  const monthsToWalk = listMonthsBetween(earliestMonthKey, targetMonthKey);

  // Track previous month's available cents per category across the rollover chain
  const prevAvailableCents = new Map<string, number>();

  const targetMonthCategories: CategoryBudgetStatus[] = [];
  const budgetedCategoriesInTargetMonth = new Set<string>();

  for (const mKey of monthsToWalk) {
    const isTargetMonth = mKey === targetMonthKey;
    const monthSpendMap = spendByMonth.get(mKey);

    for (const category of allBudgetCategories) {
      const start = categoryStartMonth.get(category);
      if (!start || mKey < start) {
        continue;
      }

      const def = defaultByCategory.get(category);
      const monthRow = monthRowsByCategory.get(category)?.get(mKey);

      const hasDefaultForMonth = Boolean(def && mKey >= def.startMonth);
      if (!monthRow && !hasDefaultForMonth) {
        // Category had a one-off month row in an earlier month, not budgeted in this month
        prevAvailableCents.delete(category);
        continue;
      }

      const targetCents = monthRow ? monthRow.amountCents : def!.amountCents;
      const prevAvail = prevAvailableCents.get(category);
      const carryOverCents = prevAvail !== undefined ? Math.max(0, prevAvail) : 0;
      const netSpentCents = monthSpendMap?.get(category) ?? 0;
      const availableCents = targetCents + carryOverCents - netSpentCents;

      prevAvailableCents.set(category, availableCents);

      if (isTargetMonth) {
        budgetedCategoriesInTargetMonth.add(category);
        targetMonthCategories.push({
          category,
          target: fromCents(targetCents),
          carryOver: fromCents(carryOverCents),
          netSpent: fromCents(netSpentCents),
          available: fromCents(availableCents),
          isOverride: Boolean(monthRow?.isOverride),
          defaultTarget: hasDefaultForMonth ? fromCents(def!.amountCents) : null,
        });
      }
    }
  }

  // Sort budgeted categories alphabetically for stable output
  targetMonthCategories.sort((a, b) => a.category.localeCompare(b.category));

  // Gather unbudgeted categories with non-zero net spend in targetMonth
  const unbudgeted: UnbudgetedCategoryStatus[] = [];
  const targetSpendMap = spendByMonth.get(targetMonthKey);
  let unbudgetedNetSpentCents = 0;

  if (targetSpendMap) {
    for (const [category, netSpentCents] of targetSpendMap.entries()) {
      if (budgetedCategoriesInTargetMonth.has(category)) {
        continue;
      }
      if (netSpentCents === 0) {
        continue;
      }
      unbudgetedNetSpentCents += netSpentCents;
      unbudgeted.push({
        category,
        netSpent: fromCents(netSpentCents),
      });
    }
  }
  unbudgeted.sort((a, b) => b.netSpent - a.netSpent || a.category.localeCompare(b.category));

  // Aggregate top-level summary in cents
  let totalTargetCents = 0;
  let totalCarryOverCents = 0;
  let budgetedNetSpentCents = 0;
  for (const item of targetMonthCategories) {
    totalTargetCents += toCents(item.target);
    totalCarryOverCents += toCents(item.carryOver);
    budgetedNetSpentCents += toCents(item.netSpent);
  }

  const totalBudgetedCents = totalTargetCents + totalCarryOverCents;
  const totalNetSpentCents = budgetedNetSpentCents + unbudgetedNetSpentCents;
  const remainingBudgetCents = totalBudgetedCents - totalNetSpentCents;

  // Daily pace only applies when viewing the current calendar month
  const today = getCurrentDateInTimeZone(input.timeZone, input.now);
  let daysLeft: number | null = null;
  let dailyPace: number | null = null;
  if (today.monthKey === targetMonthKey) {
    const totalDays = daysInMonth(today.year, today.month);
    daysLeft = Math.max(1, totalDays - today.day + 1);
    dailyPace = fromCents(Math.round(remainingBudgetCents / daysLeft));
  }

  return {
    month: toYearMonth(targetMonthKey),
    summary: {
      totalTarget: fromCents(totalTargetCents),
      totalCarryOver: fromCents(totalCarryOverCents),
      totalBudgeted: fromCents(totalBudgetedCents),
      budgetedNetSpent: fromCents(budgetedNetSpentCents),
      unbudgetedNetSpent: fromCents(unbudgetedNetSpentCents),
      totalNetSpent: fromCents(totalNetSpentCents),
      remainingBudget: fromCents(remainingBudgetCents),
      daysLeft,
      dailyPace,
    },
    categories: targetMonthCategories,
    unbudgeted,
  };
}
