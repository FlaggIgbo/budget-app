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
import {
  EvaluatableRule,
  RuleEvaluationResult,
  evaluateRules,
  evaluateCondition,
  matchesRule,
} from '../rules/matcher';

export interface CategorizeTransactionInput {
  rawDescription?: string | null;
  plaidMerchantName?: string | null;
  plaidCategory?: string | null;
  plaidDetailedCategory?: string | null;
  location?: TransactionLocation | null;
  amount?: number;
  accountId?: string | null;
  accountName?: string | null;
  userRules?: EvaluatableRule[];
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

  // 1. User-defined rules have highest precedence (evaluated in priority order)
  if (Array.isArray(input.userRules) && input.userRules.length > 0) {
    const userMatch = evaluateRules(
      {
        merchant: input.plaidMerchantName || cleaned.description,
        description: cleaned.description,
        rawDescription: input.rawDescription,
        accountId: input.accountId,
        accountName: input.accountName,
        amount: typeof input.amount === 'number' ? input.amount : 0,
      },
      input.userRules
    );

    if (userMatch && userMatch.action.type === 'SET_CATEGORY' && userMatch.action.targetCategory) {
      const targetCategory = isValidCategory(userMatch.action.targetCategory)
        ? (userMatch.action.targetCategory as CanonicalCategory)
        : 'Other';

      return {
        description: cleaned.description,
        descriptionSource: cleaned.source,
        category: targetCategory,
        categorySource: 'rule',
        matchedRuleId: userMatch.matchedRule.id,
      };
    }
  }

  // 2. Repo-defined default rules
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

  // 3. Plaid default mapping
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
  evaluateRules,
  evaluateCondition,
  matchesRule,
};
export type {
  CanonicalCategory,
  FieldSource,
  TransactionLocation,
  CategorizationRule,
  EvaluatableRule,
  RuleEvaluationResult,
};
