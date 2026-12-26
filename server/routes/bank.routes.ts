import controller = require('../controllers/bank.controller');
import ruleController = require('../controllers/rule.controller');
import requireAuth = require('../middleware/requireAuth');

// Bank connection, sync worker, and dashboard routes (all require login)
export = (app) => {
  // Plaid Link token creation
  app.post('/api/bank/link-token', requireAuth, controller.createLinkToken);

  // Bank enrollment & token exchange
  app.post('/api/bank/exchange-token', requireAuth, controller.createEnrollment);
  app.post('/api/bank/enrollments', requireAuth, controller.createEnrollment);
  app.get('/api/bank/enrollments', requireAuth, controller.listEnrollments);
  app.get('/api/bank/enrollments/:enrollmentId/accounts', requireAuth, controller.getAccounts);
  app.delete('/api/bank/enrollments/:enrollmentId', requireAuth, controller.deleteEnrollment);

  // Accounts & balances
  app.get('/api/bank/accounts', requireAuth, controller.listAllAccounts);
  app.get('/api/bank/accounts/:accountId/balances', requireAuth, controller.getBalances);
  app.get('/api/bank/accounts/:accountId/transactions', requireAuth, controller.getTransactions);

  // Transactions & sync
  app.get('/api/bank/categories', requireAuth, controller.listCategories);
  app.get('/api/bank/transactions', requireAuth, controller.listAllTransactions);
  app.patch('/api/bank/transactions/:transactionId', requireAuth, controller.updateTransaction);
  app.post('/api/bank/transactions/sync', requireAuth, controller.syncTransactions);

  // Rules & retroactive backfills
  app.get('/api/bank/rules', requireAuth, ruleController.listRules);
  app.post('/api/bank/rules', requireAuth, ruleController.createRule);
  app.put('/api/bank/rules/reorder', requireAuth, ruleController.reorderRules);
  app.patch('/api/bank/rules/:ruleId', requireAuth, ruleController.updateRule);
  app.delete('/api/bank/rules/:ruleId', requireAuth, ruleController.deleteRule);
  app.post('/api/bank/rules/:ruleId/apply', requireAuth, ruleController.applyRuleToPast);

  // Dashboard & insights
  app.get('/api/bank/net-worth', requireAuth, controller.getNetWorth);
  app.get('/api/bank/dashboard-summary', requireAuth, controller.getDashboardSummary);

  // Plaid webhook ingestion (authenticated via Plaid-Verification ES256 JWT, not user session)
  app.post('/api/bank/webhooks/plaid', controller.handlePlaidWebhook);
};
