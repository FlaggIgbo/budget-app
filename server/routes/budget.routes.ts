import { Express } from 'express';
import * as budgetController from '../controllers/budget.controller';
import requireAuth = require('../middleware/requireAuth');

// Monthly category budget routes (all require authenticated session)
export = (app: Express) => {
  app.get('/api/budgets', requireAuth, budgetController.getMonthlyBudget);
  app.put('/api/budgets/defaults/:category', requireAuth, budgetController.upsertBudgetDefault);
  app.delete('/api/budgets/defaults/:category', requireAuth, budgetController.deleteBudgetDefault);
  app.put(
    '/api/budgets/months/:month/:category',
    requireAuth,
    budgetController.upsertBudgetMonthOverride
  );
  app.delete(
    '/api/budgets/months/:month/:category',
    requireAuth,
    budgetController.deleteBudgetMonthOverride
  );
};
