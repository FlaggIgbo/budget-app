import { NextFunction, Request, Response } from 'express';
import * as budgetService from '../services/budgets/budget.service';

interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
  };
}

function isValidationError(err: unknown): err is Error {
  if (!(err instanceof Error) || !err.message) {
    return false;
  }
  return (
    err.message.includes('Invalid') ||
    err.message.includes('must be') ||
    err.message.includes('required')
  );
}

export const getMonthlyBudget = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const month = typeof req.query.month === 'string' ? req.query.month : undefined;
    const timeZone = typeof req.query.tz === 'string' ? req.query.tz : undefined;
    const snapshot = await budgetService.getMonthlyBudget(req.user!.id, month, { timeZone });
    res.json(snapshot);
  } catch (err) {
    if (isValidationError(err)) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
};

export const upsertBudgetDefault = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const category = req.params.category;
    const { amount, startMonth } = req.body ?? {};
    const timeZone = typeof req.query.tz === 'string' ? req.query.tz : undefined;
    const result = await budgetService.upsertBudgetDefault(req.user!.id, {
      category,
      amount,
      startMonth,
      timeZone,
    });
    res.json(result);
  } catch (err) {
    if (isValidationError(err)) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
};

export const deleteBudgetDefault = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const category = req.params.category;
    const timeZone = typeof req.query.tz === 'string' ? req.query.tz : undefined;
    const deleted = await budgetService.deleteBudgetDefault(req.user!.id, category, { timeZone });
    if (!deleted) {
      return res.status(404).json({ error: 'Budget default not found' });
    }
    res.status(204).send();
  } catch (err) {
    if (isValidationError(err)) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
};

export const upsertBudgetMonthOverride = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const { month, category } = req.params;
    const { amount } = req.body ?? {};
    const result = await budgetService.upsertBudgetMonthOverride(req.user!.id, {
      category,
      month,
      amount,
    });
    res.json(result);
  } catch (err) {
    if (isValidationError(err)) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
};

export const deleteBudgetMonthOverride = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const { month, category } = req.params;
    const deleted = await budgetService.deleteBudgetMonthOverride(req.user!.id, category, month);
    if (!deleted) {
      return res.status(404).json({ error: 'Budget month override not found' });
    }
    res.status(204).send();
  } catch (err) {
    if (isValidationError(err)) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
};
