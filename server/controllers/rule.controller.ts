import ruleService = require('../services/rules/rule.service');

export const listRules = async (req, res, next) => {
  try {
    const rules = await ruleService.listRules(req.user.id);
    res.json(rules);
  } catch (err) {
    next(err);
  }
};

export const createRule = async (req, res, next) => {
  try {
    const result = await ruleService.createRule(req.user.id, req.body);
    res.status(201).json(result);
  } catch (err) {
    if (
      err.message &&
      (err.message.includes('required') ||
        err.message.includes('Invalid') ||
        err.message.includes('must be'))
    ) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
};

export const updateRule = async (req, res, next) => {
  try {
    const ruleId = req.params.ruleId;
    const result = await ruleService.updateRule(req.user.id, ruleId, req.body);
    if (!result) {
      return res.status(404).json({ error: 'Rule not found' });
    }
    res.json(result);
  } catch (err) {
    if (
      err.message &&
      (err.message.includes('required') ||
        err.message.includes('Invalid') ||
        err.message.includes('must be'))
    ) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
};

export const reorderRules = async (req, res, next) => {
  try {
    const ruleIds = req.body?.ruleIds;
    const rules = await ruleService.reorderRules(req.user.id, ruleIds);
    res.json(rules);
  } catch (err) {
    if (err.message && (err.message.includes('required') || err.message.includes('not found'))) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
};

export const deleteRule = async (req, res, next) => {
  try {
    const ruleId = req.params.ruleId;
    const deleted = await ruleService.deleteRule(req.user.id, ruleId);
    if (!deleted) {
      return res.status(404).json({ error: 'Rule not found' });
    }
    res.status(204).send();
  } catch (err) {
    next(err);
  }
};

export const applyRuleToPast = async (req, res, next) => {
  try {
    const ruleId = req.params.ruleId;
    const result = await ruleService.applyRuleToPast(req.user.id, ruleId, {
      overwriteManual: Boolean(req.body?.overwriteManual),
    });
    if (!result) {
      return res.status(404).json({ error: 'Rule not found' });
    }
    res.json({ message: 'Backfill started', ruleId });
  } catch (err) {
    next(err);
  }
};

export default {
  listRules,
  createRule,
  updateRule,
  reorderRules,
  deleteRule,
  applyRuleToPast,
};
