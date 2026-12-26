import db = require('../../models');
import { isValidCategory } from '../categorization/categories';
import { enqueueRuleBackfill } from '../jobs/rule-backfill.worker';

const VALID_FIELDS = new Set([
  'merchant',
  'bank_text',
  'raw_description',
  'account',
  'account_id',
  'amount',
]);

const VALID_OPERATORS = new Set([
  'equals',
  'contains',
  'starts_with',
  'ends_with',
  'regex',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'incoming',
  'outgoing',
]);

export interface CreateRuleInput {
  name: string;
  conditions: Array<{
    field: string;
    operator: string;
    value?: any;
    direction?: 'incoming' | 'outgoing' | 'all';
  }>;
  action: {
    type: string;
    targetCategory: string;
    [key: string]: any;
  };
  matchType?: 'ALL' | 'ANY';
  priority?: number;
  applyToPast?: boolean;
  overwriteManual?: boolean;
}

export interface UpdateRuleInput {
  name?: string;
  conditions?: Array<{
    field: string;
    operator: string;
    value?: any;
    direction?: 'incoming' | 'outgoing' | 'all';
  }>;
  action?: {
    type: string;
    targetCategory: string;
    [key: string]: any;
  };
  matchType?: 'ALL' | 'ANY';
  priority?: number;
  applyToPast?: boolean;
  overwriteManual?: boolean;
}

export function validateRuleData(data: Partial<CreateRuleInput>, isUpdate = false) {
  if (!isUpdate || data.name !== undefined) {
    if (!data.name || typeof data.name !== 'string' || !data.name.trim()) {
      throw new Error('Rule name is required');
    }
  }

  if (!isUpdate || data.conditions !== undefined) {
    if (!Array.isArray(data.conditions) || data.conditions.length === 0) {
      throw new Error('At least one condition is required');
    }
    for (const cond of data.conditions) {
      if (!cond || !VALID_FIELDS.has(cond.field)) {
        throw new Error(`Invalid condition field: ${cond?.field}`);
      }
      if (!VALID_OPERATORS.has(cond.operator)) {
        throw new Error(`Invalid condition operator: ${cond?.operator}`);
      }
    }
  }

  if (!isUpdate || data.action !== undefined) {
    if (!data.action || typeof data.action !== 'object') {
      throw new Error('Rule action is required');
    }
    if (data.action.type === 'SET_CATEGORY') {
      if (!data.action.targetCategory || !isValidCategory(data.action.targetCategory)) {
        throw new Error(`Invalid target category: ${data.action.targetCategory}`);
      }
    }
  }

  if (data.matchType !== undefined && data.matchType !== 'ALL' && data.matchType !== 'ANY') {
    throw new Error('matchType must be ALL or ANY');
  }
}

export async function listRules(userId: string) {
  return await db.Rule.findAll({
    where: { userId },
    order: [
      ['priority', 'ASC'],
      ['createdAt', 'ASC'],
    ],
  });
}

export async function createRule(userId: string, data: CreateRuleInput) {
  validateRuleData(data, false);

  let priority = data.priority;
  if (typeof priority !== 'number') {
    const count = await db.Rule.count({ where: { userId } });
    priority = count;
  }

  const rule = await db.Rule.create({
    userId,
    name: data.name.trim(),
    priority,
    matchType: data.matchType || 'ALL',
    conditions: data.conditions,
    action: data.action,
  });

  let backfillEnqueued = false;
  if (data.applyToPast) {
    await enqueueRuleBackfill(userId, rule.id, {
      overwriteManual: Boolean(data.overwriteManual),
    });
    backfillEnqueued = true;
  }

  return { rule, backfillEnqueued };
}

export async function updateRule(userId: string, ruleId: string, data: UpdateRuleInput) {
  const rule = await db.Rule.findOne({
    where: { id: ruleId, userId },
  });

  if (!rule) {
    return null;
  }

  validateRuleData(data, true);

  const updates: Record<string, any> = {};
  if (data.name !== undefined) updates.name = data.name.trim();
  if (data.conditions !== undefined) updates.conditions = data.conditions;
  if (data.action !== undefined) updates.action = data.action;
  if (data.matchType !== undefined) updates.matchType = data.matchType;
  if (typeof data.priority === 'number') updates.priority = data.priority;

  await rule.update(updates);

  let backfillEnqueued = false;
  if (data.applyToPast) {
    await enqueueRuleBackfill(userId, rule.id, {
      overwriteManual: Boolean(data.overwriteManual),
    });
    backfillEnqueued = true;
  }

  return { rule, backfillEnqueued };
}

export async function reorderRules(userId: string, ruleIds: string[]) {
  if (!Array.isArray(ruleIds) || ruleIds.length === 0) {
    throw new Error('ruleIds array is required');
  }

  const existingRules = await db.Rule.findAll({
    where: { userId },
  });

  const ruleMap = new Map(existingRules.map((r: any) => [r.id, r]));

  // Verify all provided ruleIds belong to the user
  for (const id of ruleIds) {
    if (!ruleMap.has(id)) {
      throw new Error(`Rule ${id} not found or unauthorized`);
    }
  }

  // Update priorities sequentially
  await db.sequelize.transaction(async (t) => {
    for (let i = 0; i < ruleIds.length; i++) {
      const id = ruleIds[i];
      await db.Rule.update({ priority: i }, { where: { id, userId }, transaction: t });
    }
  });

  return await listRules(userId);
}

export async function deleteRule(userId: string, ruleId: string) {
  const rule = await db.Rule.findOne({
    where: { id: ruleId, userId },
  });

  if (!rule) {
    return false;
  }

  await rule.destroy();
  return true;
}

export async function applyRuleToPast(
  userId: string,
  ruleId: string,
  options: { overwriteManual?: boolean } = {}
) {
  const rule = await db.Rule.findOne({
    where: { id: ruleId, userId },
  });

  if (!rule) {
    return null;
  }

  await enqueueRuleBackfill(userId, rule.id, {
    overwriteManual: Boolean(options.overwriteManual),
  });

  return { ruleId: rule.id, enqueued: true };
}

export default {
  listRules,
  createRule,
  updateRule,
  reorderRules,
  deleteRule,
  applyRuleToPast,
  validateRuleData,
};
