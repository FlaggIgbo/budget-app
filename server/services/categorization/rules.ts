import { CanonicalCategory } from './categories';

export interface TransactionLocation {
  address?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  country?: string | null;
  lat?: number | null;
  lon?: number | null;
}

export interface CategorizationRuleInput {
  cleanedDescription: string;
  rawDescription?: string | null;
  plaidMerchantName?: string | null;
  plaidPrimary?: string | null;
  plaidDetailed?: string | null;
  location?: TransactionLocation | null;
  amount?: number;
}

export interface CategorizationRule {
  id: string;
  category: CanonicalCategory;
  merchantPattern?: RegExp;
  city?: string;
  region?: string;
  plaidPrimary?: string;
  plaidDetailed?: string;
  amountSign?: 'expense' | 'income';
}

// Repo-defined deterministic categorization rules evaluated in priority order.
// Rules override Plaid's baseline category; manual user edits always win over rules.
export const CATEGORIZATION_RULES: CategorizationRule[] = [
  {
    id: 'refuge-brooklyn-club',
    merchantPattern: /\brefuge\b/i,
    city: 'brooklyn',
    category: 'Club',
  },
  {
    id: 'whole-foods-groceries',
    merchantPattern: /\b(whole foods|trader joe'?s|wegmans|aldi|kroger|safeway)\b/i,
    amountSign: 'expense',
    category: 'Groceries',
  },
  {
    id: 'rent-housing',
    merchantPattern: /\b(avalon communities|equity residential|\brent\b)\b/i,
    amountSign: 'expense',
    category: 'Housing',
  },
  {
    id: 'utilities-electric-gas',
    merchantPattern: /\b(con edison|coned|national grid|pg&e|verizon fios|spectrum)\b/i,
    amountSign: 'expense',
    category: 'Bills & Utilities',
  },
  {
    id: 'amazon-shopping',
    merchantPattern: /^amazon$/i,
    amountSign: 'expense',
    category: 'Shopping',
  },
  {
    id: 'coffee-food-drink',
    merchantPattern: /\b(blue bottle|starbucks|dunkin)\b/i,
    amountSign: 'expense',
    category: 'Food & Drink',
  },
];

export function matchCategorizationRule(
  input: CategorizationRuleInput,
  rules: CategorizationRule[] = CATEGORIZATION_RULES
): CategorizationRule | null {
  const merchantText = [input.cleanedDescription, input.rawDescription, input.plaidMerchantName]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ');
  const city = (input.location?.city || '').trim().toLowerCase();
  const region = (input.location?.region || '').trim().toLowerCase();
  const primary = (input.plaidPrimary || '').trim().toUpperCase();
  const detailed = (input.plaidDetailed || '').trim().toUpperCase();

  for (const rule of rules) {
    if (rule.merchantPattern && !rule.merchantPattern.test(merchantText)) {
      continue;
    }
    if (rule.city && city !== rule.city.toLowerCase()) {
      continue;
    }
    if (rule.region && region !== rule.region.toLowerCase()) {
      continue;
    }
    if (rule.plaidPrimary && primary !== rule.plaidPrimary.toUpperCase()) {
      continue;
    }
    if (rule.plaidDetailed && detailed !== rule.plaidDetailed.toUpperCase()) {
      continue;
    }
    if (rule.amountSign && typeof input.amount === 'number') {
      if (rule.amountSign === 'expense' && input.amount >= 0) continue;
      if (rule.amountSign === 'income' && input.amount <= 0) continue;
    }
    return rule;
  }

  return null;
}
