export type ConditionField =
  | 'merchant'
  | 'bank_text'
  | 'raw_description'
  | 'account'
  | 'account_id'
  | 'amount';

export type ConditionOperator =
  | 'equals'
  | 'contains'
  | 'starts_with'
  | 'ends_with'
  | 'regex'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'incoming'
  | 'outgoing';

export interface RuleCondition {
  field: ConditionField;
  operator: ConditionOperator;
  value?: string | number | [number, number] | null;
  direction?: 'incoming' | 'outgoing' | 'all';
}

export type MatchType = 'ALL' | 'ANY';

export type RuleActionType = 'SET_CATEGORY' | 'NOTIFY_ALERT';

export interface RuleAction {
  type: RuleActionType;
  targetCategory?: string;
  [key: string]: any;
}

export interface EvaluatableRule {
  id: string;
  name?: string;
  userId?: string;
  priority?: number;
  matchType?: MatchType;
  conditions: RuleCondition[];
  action: RuleAction;
}

export interface MatchableTransaction {
  merchant?: string | null;
  description?: string | null;
  rawDescription?: string | null;
  accountId?: string | null;
  accountName?: string | null;
  amount: number;
}

/**
 * Pure predicate evaluator: evaluates a single condition against a transaction.
 * Reusable across both transaction categorization rules and future alert triggers.
 */
export function evaluateCondition(tx: MatchableTransaction, condition: RuleCondition): boolean {
  if (!condition || !condition.field) {
    return false;
  }

  const field = condition.field;
  const operator = condition.operator;
  const rawValue = condition.value;

  switch (field) {
    case 'merchant': {
      const targetText = String(tx.merchant || tx.description || '').trim();
      return matchString(targetText, operator, rawValue);
    }

    case 'bank_text':
    case 'raw_description': {
      const targetText = String(tx.rawDescription || tx.description || '').trim();
      return matchString(targetText, operator, rawValue);
    }

    case 'account':
    case 'account_id': {
      const targetId = String(tx.accountId || '').trim();
      const targetName = String(tx.accountName || '').trim();
      const searchVal = String(rawValue || '').trim();
      if (!searchVal) return true;
      return (
        targetId.toLowerCase() === searchVal.toLowerCase() ||
        targetName.toLowerCase() === searchVal.toLowerCase()
      );
    }

    case 'amount': {
      return matchAmount(tx.amount, condition);
    }

    default:
      return false;
  }
}

/**
 * Case-insensitive string matching supporting substring, prefix, suffix, equality, and safe regex.
 */
function matchString(text: string, operator: ConditionOperator, value: unknown): boolean {
  const normalizedText = text.toLowerCase();
  const pattern = String(value ?? '')
    .trim()
    .toLowerCase();

  switch (operator) {
    case 'equals':
      return normalizedText === pattern;

    case 'contains':
      return normalizedText.includes(pattern);

    case 'starts_with':
      return normalizedText.startsWith(pattern);

    case 'ends_with':
      return normalizedText.endsWith(pattern);

    case 'regex': {
      try {
        const rawPattern = String(value ?? '');
        const regex = new RegExp(rawPattern, 'i');
        return regex.test(text);
      } catch {
        // Safe regex failure fallback: do not crash on invalid user-supplied regex
        return false;
      }
    }

    default:
      return false;
  }
}

/**
 * Evaluates amount condition against transaction amount.
 * Note on sign:
 * Budget App stores outflows/expenses as negative numbers (< 0)
 * and inflows/deposits as positive numbers (> 0).
 */
function matchAmount(actualAmount: number, condition: RuleCondition): boolean {
  const { operator, value, direction } = condition;

  // Direction checks
  if (operator === 'incoming') {
    return actualAmount > 0;
  }
  if (operator === 'outgoing') {
    return actualAmount < 0;
  }

  if (direction === 'incoming' && actualAmount <= 0) {
    return false;
  }
  if (direction === 'outgoing' && actualAmount >= 0) {
    return false;
  }

  // Normalize comparison values:
  // If user specified direction 'outgoing' or is comparing against positive numbers for an expense,
  // compare against the absolute value Math.abs(actualAmount).
  const isOutgoing = actualAmount < 0 || direction === 'outgoing';
  const effectiveAmount =
    isOutgoing && typeof value === 'number' && value > 0 ? Math.abs(actualAmount) : actualAmount;

  const numValue = typeof value === 'number' ? value : Number(value);

  switch (operator) {
    case 'equals':
      return !Number.isNaN(numValue) && Math.abs(effectiveAmount - numValue) < 0.001;

    case 'gt':
      return !Number.isNaN(numValue) && effectiveAmount > numValue;

    case 'gte':
      return !Number.isNaN(numValue) && effectiveAmount >= numValue;

    case 'lt':
      return !Number.isNaN(numValue) && effectiveAmount < numValue;

    case 'lte':
      return !Number.isNaN(numValue) && effectiveAmount <= numValue;

    case 'between': {
      if (Array.isArray(value) && value.length === 2) {
        const [rawMin, rawMax] = value.map(Number);
        const min = Math.min(rawMin, rawMax);
        const max = Math.max(rawMin, rawMax);
        const testAmt = isOutgoing && min >= 0 ? Math.abs(actualAmount) : actualAmount;
        return testAmt >= min && testAmt <= max;
      }
      return false;
    }

    default:
      return false;
  }
}

/**
 * Evaluates whether a transaction satisfies all or any of a rule's conditions.
 */
export function matchesRule(tx: MatchableTransaction, rule: EvaluatableRule): boolean {
  if (!rule || !Array.isArray(rule.conditions) || rule.conditions.length === 0) {
    return false;
  }

  const matchType = rule.matchType || 'ALL';

  if (matchType === 'ANY') {
    return rule.conditions.some((cond) => evaluateCondition(tx, cond));
  }

  // Default is 'ALL'
  return rule.conditions.every((cond) => evaluateCondition(tx, cond));
}

export interface RuleEvaluationResult {
  matchedRule: EvaluatableRule;
  action: RuleAction;
}

/**
 * Evaluates a list of rules against a transaction in priority order (first matching rule wins).
 * Returns the matching rule and its action, or null if no rule matches.
 */
export function evaluateRules(
  tx: MatchableTransaction,
  rules: EvaluatableRule[]
): RuleEvaluationResult | null {
  if (!Array.isArray(rules) || rules.length === 0) {
    return null;
  }

  // Sort by priority ascending (lower priority index = higher precedence)
  const sorted = [...rules].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));

  for (const rule of sorted) {
    if (matchesRule(tx, rule)) {
      return {
        matchedRule: rule,
        action: rule.action,
      };
    }
  }

  return null;
}
