import {
  CANONICAL_CATEGORIES,
  CanonicalCategory,
  FieldSource,
  isValidCategory,
  mapPlaidCategoryToCanonical,
} from './categories';
import { cleanMerchantDescription } from './merchant-cleaner';
import {
  CATEGORIZATION_RULES,
  CategorizationRule,
  matchCategorizationRule,
  TransactionLocation,
} from './rules';

export interface CategorizeTransactionInput {
  rawDescription?: string | null;
  plaidMerchantName?: string | null;
  plaidCategory?: string | null;
  plaidDetailedCategory?: string | null;
  location?: TransactionLocation | null;
  amount?: number;
}

export interface CategorizeTransactionResult {
  description: string;
  descriptionSource: FieldSource;
  category: CanonicalCategory;
  categorySource: FieldSource;
  matchedRuleId: string | null;
}

export function categorizeTransaction(
  input: CategorizeTransactionInput,
  rules: CategorizationRule[] = CATEGORIZATION_RULES
): CategorizeTransactionResult {
  const cleaned = cleanMerchantDescription(input.rawDescription, input.plaidMerchantName);

  const matchedRule = matchCategorizationRule(
    {
      cleanedDescription: cleaned.description,
      rawDescription: input.rawDescription,
      plaidMerchantName: input.plaidMerchantName,
      plaidPrimary: input.plaidCategory,
      plaidDetailed: input.plaidDetailedCategory,
      location: input.location,
      amount: input.amount,
    },
    rules
  );

  if (matchedRule) {
    return {
      description: cleaned.description,
      descriptionSource: cleaned.source,
      category: matchedRule.category,
      categorySource: 'rule',
      matchedRuleId: matchedRule.id,
    };
  }

  const plaidMapped = mapPlaidCategoryToCanonical(input.plaidCategory, input.plaidDetailedCategory);

  return {
    description: cleaned.description,
    descriptionSource: cleaned.source,
    category: plaidMapped,
    categorySource: 'plaid',
    matchedRuleId: null,
  };
}

export {
  CANONICAL_CATEGORIES,
  isValidCategory,
  mapPlaidCategoryToCanonical,
  cleanMerchantDescription,
  CATEGORIZATION_RULES,
  matchCategorizationRule,
};
export type { CanonicalCategory, FieldSource, TransactionLocation, CategorizationRule };
