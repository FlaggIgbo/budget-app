import bankService = require('../services/banking/bank.service');
import plaidWebhook = require('../services/banking/plaid.webhook');

// ============================================================================
// BANK CONTROLLER (API SERVER ENDPOINTS)
// Handles requests from Browser (Plaid Link UI & Finance Dashboard)
// ============================================================================

// POST /link-token -> Create a Plaid Link token for the authenticated user
export const createLinkToken = async (req, res, next) => {
  try {
    const tokenData = await bankService.createLinkToken(req.user.id, {
      email: req.user.email,
      phone: req.user.phone,
    });
    res.json(tokenData);
  } catch (err) {
    next(err);
  }
};

// POST /exchange-token and POST /enrollments -> Exchange public_token, save encrypted access_token & sync
export const createEnrollment = async (req, res, next) => {
  try {
    const publicToken = req.body?.public_token || req.body?.publicToken;
    const accessToken = req.body?.accessToken;
    const enrollmentId =
      req.body?.enrollmentId || req.body?.item_id || req.body?.enrollment?.id || null;
    const institutionName =
      req.body?.institutionName ||
      req.body?.institution?.name ||
      req.body?.enrollment?.institution?.name ||
      null;

    if (!publicToken && (!accessToken || !enrollmentId)) {
      return res
        .status(400)
        .json({ error: 'public_token (or accessToken and enrollmentId) required' });
    }

    const enrollment = await bankService.createEnrollment(req.user.id, {
      publicToken,
      accessToken,
      enrollmentId,
      institutionName,
    });

    res.status(201).json(enrollment);
  } catch (err) {
    next(err);
  }
};

// GET /enrollments -> List all connected bank institutions for current user
export const listEnrollments = async (req, res, next) => {
  try {
    const enrollments = await bankService.listEnrollments(req.user.id);
    res.json(enrollments);
  } catch (err) {
    next(err);
  }
};

// GET /accounts -> Get all persisted accounts + balances from App Database
export const listAllAccounts = async (req, res, next) => {
  try {
    const enrollmentId = req.query.enrollmentId || null;
    const accounts = await bankService.listStoredAccounts(req.user.id, enrollmentId);
    res.json(accounts);
  } catch (err) {
    next(err);
  }
};

// GET /categories -> Return canonical transaction categories
export const listCategories = async (_req, res, next) => {
  try {
    res.json({ categories: bankService.listCategories() });
  } catch (err) {
    next(err);
  }
};

// PATCH /transactions/:transactionId -> Save manual category/description edit for a single posted transaction
export const updateTransaction = async (req, res, next) => {
  try {
    const transactionId = req.params.transactionId;
    if (!transactionId) {
      return res.status(400).json({ error: 'transactionId required' });
    }

    const timeZone =
      typeof req.query?.tz === 'string'
        ? req.query.tz
        : typeof req.body?.timeZone === 'string'
          ? req.body.timeZone
          : undefined;

    const updated = await bankService.updateTransaction(
      req.user.id,
      transactionId,
      {
        category: req.body?.category,
        description: req.body?.description,
      },
      { timeZone }
    );

    if (!updated) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    res.json(updated);
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    next(err);
  }
};

// GET /transactions -> Get persisted transactions (SQL-filtered & cursor-paginated)
export const listAllTransactions = async (req, res, next) => {
  try {
    const filters = {
      enrollmentId: req.query.enrollmentId,
      institutionName: req.query.institutionName,
      accountId: req.query.accountId,
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      limit: req.query.limit,
      count: req.query.count,
      cursor: req.query.cursor,
    };
    const page = await bankService.listStoredTransactionsPage(req.user.id, filters);
    if (page.nextCursor) {
      res.setHeader('X-Next-Cursor', page.nextCursor);
    }
    res.json(page);
  } catch (err) {
    next(err);
  }
};

// POST /transactions/sync -> Trigger Sync Worker (balances + transactions with cursor)
export const syncTransactions = async (req, res, next) => {
  try {
    const enrollmentId = req.body?.enrollmentId || req.query?.enrollmentId || null;
    const timeZone =
      typeof req.query?.tz === 'string'
        ? req.query.tz
        : typeof req.body?.timeZone === 'string'
          ? req.body.timeZone
          : undefined;
    const synced = await bankService.syncUserTransactions(req.user.id, enrollmentId, { timeZone });
    if (synced === null) {
      return res.status(404).json({ error: 'Enrollment not found' });
    }
    res.json({ synced });
  } catch (err) {
    next(err);
  }
};

// GET /enrollments/:enrollmentId/accounts -> Sync and return accounts for an enrollment
export const getAccounts = async (req, res, next) => {
  try {
    const timeZone = typeof req.query?.tz === 'string' ? req.query.tz : undefined;
    const accounts = await bankService.getAccountsForEnrollment(
      req.user.id,
      req.params.enrollmentId,
      { timeZone }
    );

    if (!accounts) {
      return res.status(404).json({ error: 'Enrollment not found' });
    }

    res.json(accounts);
  } catch (err) {
    next(err);
  }
};

// GET /accounts/:accountId/balances -> Get balance for a specific bank account
export const getBalances = async (req, res, next) => {
  try {
    const enrollmentId = req.query.enrollmentId;
    if (!enrollmentId) {
      return res.status(400).json({ error: 'enrollmentId query param required' });
    }

    const balances = await bankService.getBalancesForAccount(
      req.user.id,
      enrollmentId,
      req.params.accountId
    );

    if (!balances) {
      return res.status(404).json({ error: 'Enrollment not found' });
    }

    res.json(balances);
  } catch (err) {
    next(err);
  }
};

// GET /accounts/:accountId/transactions -> Get transactions for a bank account from Plaid
export const getTransactions = async (req, res, next) => {
  try {
    const enrollmentId = req.query.enrollmentId;
    if (!enrollmentId) {
      return res.status(400).json({ error: 'enrollmentId query param required' });
    }

    const params: Record<string, any> = {};
    if (req.query.count) params.count = req.query.count;
    if (req.query.from_id) params.from_id = req.query.from_id;
    if (req.query.start_date) params.start_date = req.query.start_date;
    if (req.query.end_date) params.end_date = req.query.end_date;
    if (req.query.from_date) params.start_date = req.query.from_date;
    if (req.query.to_date) params.end_date = req.query.to_date;

    const transactions = await bankService.getTransactionsForAccount(
      req.user.id,
      enrollmentId,
      req.params.accountId,
      params
    );

    if (!transactions) {
      return res.status(404).json({ error: 'Enrollment not found' });
    }

    res.json(transactions);
  } catch (err) {
    next(err);
  }
};

// GET /net-worth -> Calculate net worth (Total Assets minus Total Liabilities)
export const getNetWorth = async (req, res, next) => {
  try {
    const result = await bankService.getNetWorth(req.user.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
};

// GET /dashboard-summary -> Get monthly dashboard summary (income, expenses, spending by category)
export const getDashboardSummary = async (req, res, next) => {
  try {
    const monthsBack = parseInt(req.query.months, 10) || 3;
    const summary = await bankService.getDashboardSummary(req.user.id, monthsBack);
    res.json(summary);
  } catch (err) {
    next(err);
  }
};

// DELETE /enrollments/:enrollmentId and POST /item/remove -> Disconnect Handler
export const deleteEnrollment = async (req, res, next) => {
  try {
    const enrollmentId = req.params.enrollmentId || req.body?.enrollmentId;
    if (!enrollmentId) {
      return res.status(400).json({ error: 'enrollmentId required' });
    }

    const deleted = await bankService.deleteEnrollment(req.user.id, enrollmentId);
    if (!deleted) {
      return res.status(404).json({ error: 'Enrollment not found' });
    }

    res.status(204).send();
  } catch (err) {
    next(err);
  }
};

// POST /webhooks/plaid -> Verify Plaid-Verification JWT and emit domain events onto RabbitMQ
export const handlePlaidWebhook = async (req, res, next) => {
  try {
    const result = await plaidWebhook.handlePlaidWebhook(req.body, {
      rawBody: req.rawBody,
      verificationHeader: req.get('Plaid-Verification'),
    });

    if (!result.ok) {
      return res.status(result.status || 400).json({ error: result.error });
    }

    return res.status(200).json({
      ok: true,
      ignored: Boolean(result.ignored),
      eventId: result.eventId || null,
      eventType: result.eventType || null,
    });
  } catch (err) {
    next(err);
  }
};
