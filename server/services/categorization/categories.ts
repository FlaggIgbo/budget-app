export const CANONICAL_CATEGORIES = [
  'Food & Drink',
  'Groceries',
  'Shopping',
  'Transportation',
  'Travel',
  'Bills & Utilities',
  'Housing',
  'Entertainment',
  'Club',
  'Healthcare',
  'Personal Care',
  'Income',
  'Transfer',
  'Other',
] as const;

export type CanonicalCategory = (typeof CANONICAL_CATEGORIES)[number];

export const NON_SPENDING_CATEGORIES = ['Income', 'Transfer'] as const;
const NON_SPENDING_SET = new Set<string>(NON_SPENDING_CATEGORIES);

export const BUDGETABLE_CATEGORIES = CANONICAL_CATEGORIES.filter(
  (category) => !NON_SPENDING_SET.has(category)
) as ReadonlyArray<Exclude<CanonicalCategory, 'Income' | 'Transfer'>>;

export type BudgetableCategory = (typeof BUDGETABLE_CATEGORIES)[number];

const BUDGETABLE_SET = new Set<string>(BUDGETABLE_CATEGORIES);

export type FieldSource = 'plaid' | 'rule' | 'user';

const CANONICAL_SET = new Set<string>(CANONICAL_CATEGORIES);

const PLAID_DETAILED_TO_CANONICAL: Record<string, CanonicalCategory> = {
  FOOD_AND_DRINK_GROCERIES: 'Groceries',
  FOOD_AND_DRINK_COFFEE: 'Food & Drink',
  FOOD_AND_DRINK_FAST_FOOD: 'Food & Drink',
  FOOD_AND_DRINK_RESTAURANT: 'Food & Drink',
  FOOD_AND_DRINK_BEER_WINE_AND_LIQUOR: 'Food & Drink',
  FOOD_AND_DRINK_VENDING_MACHINES: 'Food & Drink',
  FOOD_AND_DRINK_OTHER_FOOD_AND_DRINK: 'Food & Drink',
  ENTERTAINMENT_NIGHTLIFE: 'Club',
  ENTERTAINMENT_CASINOS_AND_GAMBLING: 'Entertainment',
  ENTERTAINMENT_MUSIC_AND_AUDIO: 'Entertainment',
  ENTERTAINMENT_SPORTING_EVENTS_AMUSEMENT_PARKS_AND_MUSEUMS: 'Entertainment',
  ENTERTAINMENT_TV_AND_MOVIES: 'Entertainment',
  ENTERTAINMENT_VIDEO_GAMES: 'Entertainment',
  ENTERTAINMENT_OTHER_ENTERTAINMENT: 'Entertainment',
  RENT_AND_UTILITIES_RENT: 'Housing',
  RENT_AND_UTILITIES_GAS_AND_ELECTRICITY: 'Bills & Utilities',
  RENT_AND_UTILITIES_INTERNET_AND_CABLE: 'Bills & Utilities',
  RENT_AND_UTILITIES_SEWAGE_AND_WASTE_MANAGEMENT: 'Bills & Utilities',
  RENT_AND_UTILITIES_TELEPHONE: 'Bills & Utilities',
  RENT_AND_UTILITIES_WATER: 'Bills & Utilities',
  RENT_AND_UTILITIES_OTHER_UTILITIES: 'Bills & Utilities',
  LOAN_PAYMENTS_MORTGAGE_PAYMENT: 'Housing',
  LOAN_PAYMENTS_CREDIT_CARD_PAYMENT: 'Transfer',
  HOME_IMPROVEMENT_FURNITURE: 'Housing',
  HOME_IMPROVEMENT_HARDWARE: 'Housing',
  HOME_IMPROVEMENT_REPAIR_AND_MAINTENANCE: 'Housing',
  HOME_IMPROVEMENT_SECURITY: 'Housing',
  HOME_IMPROVEMENT_OTHER_HOME_IMPROVEMENT: 'Housing',
};

const PLAID_PRIMARY_TO_CANONICAL: Record<string, CanonicalCategory> = {
  FOOD_AND_DRINK: 'Food & Drink',
  GENERAL_MERCHANDISE: 'Shopping',
  TRANSPORTATION: 'Transportation',
  TRAVEL: 'Travel',
  RENT_AND_UTILITIES: 'Bills & Utilities',
  LOAN_PAYMENTS: 'Bills & Utilities',
  BANK_FEES: 'Bills & Utilities',
  HOME_IMPROVEMENT: 'Housing',
  ENTERTAINMENT: 'Entertainment',
  MEDICAL: 'Healthcare',
  PERSONAL_CARE: 'Personal Care',
  INCOME: 'Income',
  TRANSFER_IN: 'Transfer',
  TRANSFER_OUT: 'Transfer',
  GENERAL_SERVICES: 'Other',
  GOVERNMENT_AND_NON_PROFIT: 'Other',
};

const LEGACY_LABEL_ALIASES: Record<string, CanonicalCategory> = {
  'food and drink': 'Food & Drink',
  'food & drink': 'Food & Drink',
  'food & dining': 'Food & Drink',
  groceries: 'Groceries',
  shopping: 'Shopping',
  'general merchandise': 'Shopping',
  transportation: 'Transportation',
  travel: 'Travel',
  'rent and utilities': 'Bills & Utilities',
  'bills & utilities': 'Bills & Utilities',
  utilities: 'Bills & Utilities',
  'loan payments': 'Bills & Utilities',
  'bank fees': 'Bills & Utilities',
  housing: 'Housing',
  'home improvement': 'Housing',
  entertainment: 'Entertainment',
  club: 'Club',
  nightlife: 'Club',
  medical: 'Healthcare',
  healthcare: 'Healthcare',
  'personal care': 'Personal Care',
  income: 'Income',
  transfer: 'Transfer',
  'transfer in': 'Transfer',
  'transfer out': 'Transfer',
  other: 'Other',
  uncategorized: 'Other',
  'general services': 'Other',
};

export function isValidCategory(value: unknown): value is CanonicalCategory {
  return typeof value === 'string' && CANONICAL_SET.has(value);
}

export function isBudgetableCategory(value: unknown): value is BudgetableCategory {
  return typeof value === 'string' && BUDGETABLE_SET.has(value);
}

export function mapPlaidCategoryToCanonical(
  plaidPrimary?: string | null,
  plaidDetailed?: string | null
): CanonicalCategory {
  if (typeof plaidDetailed === 'string' && plaidDetailed.trim()) {
    const detailedKey = plaidDetailed.trim().toUpperCase().replace(/\s+/g, '_');
    if (PLAID_DETAILED_TO_CANONICAL[detailedKey]) {
      return PLAID_DETAILED_TO_CANONICAL[detailedKey];
    }
  }

  if (typeof plaidPrimary === 'string' && plaidPrimary.trim()) {
    const trimmed = plaidPrimary.trim();
    if (CANONICAL_SET.has(trimmed)) {
      return trimmed as CanonicalCategory;
    }

    const primaryKey = trimmed.toUpperCase().replace(/\s+/g, '_');
    if (PLAID_PRIMARY_TO_CANONICAL[primaryKey]) {
      return PLAID_PRIMARY_TO_CANONICAL[primaryKey];
    }

    const legacyKey = trimmed.toLowerCase();
    if (LEGACY_LABEL_ALIASES[legacyKey]) {
      return LEGACY_LABEL_ALIASES[legacyKey];
    }
  }

  return 'Other';
}
