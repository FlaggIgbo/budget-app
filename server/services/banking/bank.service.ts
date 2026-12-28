import { Op, QueryTypes } from 'sequelize';
import db = require('../../models');
import bankAdapter = require('./plaid.adapter');
import secretsVault = require('./secrets.vault');
import syncWorker = require('./sync.worker');
import disconnectHandler = require('./disconnect.handler');
import emailService = require('../communications/email.service');
import eventBus = require('../events/eventBus.service');
import budgetAlerts = require('../budgets/budget-alerts');
import queueService = require('../jobs/queue.service');
import { CANONICAL_CATEGORIES, isValidCategory } from '../categorization';

// ============================================================================
// BANK SERVICE (API SERVER BUSINESS LOGIC)
// Coordinates the Secrets Vault, Sync Worker, Disconnect Handler, and App DB.
// Written with simple loops and step-by-step logic.
// ============================================================================

// Round a number to 2 decimal places (cents)
function roundToCents(amount) {
  return Math.round(amount * 100) / 100;
}

// Serialize a Sequelize Transaction row into the public API shape
function serializeTransaction(t) {
  return {
    id: t.transactionId,
    transactionId: t.transactionId,
    accountId: t.accountId,
    enrollmentId: t.enrollmentId,
    date: t.date,
    description: t.description,
    rawDescription: t.rawDescription || null,
    amount: parseFloat(t.amount) || 0,
    category: t.category || 'Other',
    categorySource: t.categorySource || 'plaid',
    descriptionSource: t.descriptionSource || 'plaid',
    pending: Boolean(t.pending),
    location: t.location || null,
    accountName: t.accountName,
    institutionName: t.institutionName || null,
  };
}

// Return the canonical list of transaction categories
function listCategories(): string[] {
  return Array.from(CANONICAL_CATEGORIES);
}

// Update a single posted transaction's category and/or description (PATCH /transactions/:transactionId)
async function updateTransaction(
  userId: string,
  transactionId: string,
  patch: { category?: unknown; description?: unknown },
  options: { timeZone?: string } = {}
) {
  const hasCategory = patch.category !== undefined;
  const hasDescription = patch.description !== undefined;

  if (!hasCategory && !hasDescription) {
    const err: any = new Error('At least one of category or description is required');
    err.statusCode = 400;
    throw err;
  }

  let validatedCategory: string | undefined;
  if (hasCategory) {
    if (!isValidCategory(patch.category)) {
      const err: any = new Error('Invalid category');
      err.statusCode = 400;
      throw err;
    }
    validatedCategory = patch.category;
  }

  let validatedDescription: string | undefined;
  if (hasDescription) {
    if (typeof patch.description !== 'string') {
      const err: any = new Error('Description must be a string');
      err.statusCode = 400;
      throw err;
    }
    const trimmed = patch.description.trim();
    if (!trimmed || trimmed.length > 255) {
      const err: any = new Error('Description must be between 1 and 255 characters');
      err.statusCode = 400;
      throw err;
    }
    validatedDescription = trimmed;
  }

  const txn = await db.Transaction.findOne({
    where: { transactionId, userId },
  });

  if (!txn) {
    return null;
  }

  if (txn.pending) {
    const err: any = new Error('Pending transactions cannot be edited until they post.');
    err.statusCode = 409;
    throw err;
  }

  const updates: Record<string, any> = {};
  if (validatedCategory !== undefined) {
    updates.category = validatedCategory;
    updates.categorySource = 'user';
  }
  if (validatedDescription !== undefined) {
    updates.description = validatedDescription;
    updates.descriptionSource = 'user';
  }

  const previousCategory = txn.category;
  await txn.update(updates);

  // Changing a transaction's category moves spend between categories, which can
  // cross a budget threshold without any sync taking place.
  if (validatedCategory !== undefined && validatedCategory !== previousCategory) {
    await budgetAlerts.evaluateBudgetThresholdsSafely(
      userId,
      {
        action: 'transaction.update',
        transactionId,
      },
      { timeZone: options.timeZone }
    );
  }

  return serializeTransaction(txn);
}

// Get Plaid public configuration
function getConnectConfig() {
  return bankAdapter.getConnectConfig();
}

// Create a Plaid Link token for the authenticated user (POST /link-token)
async function createLinkToken(
  userId,
  userProfile?: { email?: string | null; phone?: string | null }
) {
  return await bankAdapter.createLinkToken(userId, userProfile);
}

// Exchange public_token (if provided), save encrypted access_token in Secrets Vault, and run initial Sync Worker
// (POST /exchange-token and POST /enrollments)
async function createEnrollment(
  userId,
  { publicToken, accessToken, enrollmentId, institutionName }
) {
  let resolvedAccessToken = accessToken;
  let resolvedEnrollmentId = enrollmentId;

  // Exchange Plaid public_token for permanent access_token + item_id when needed
  if (publicToken && !resolvedAccessToken) {
    const exchanged = await bankAdapter.exchangePublicToken(publicToken);
    resolvedAccessToken = exchanged.access_token;
    resolvedEnrollmentId = resolvedEnrollmentId || exchanged.item_id;
  }

  // Step 1: Store encrypted access_token in Secrets Vault (enrollments table)
  const enrollment = await secretsVault.storeEnrollmentToken(userId, {
    enrollmentId: resolvedEnrollmentId,
    accessToken: resolvedAccessToken,
    institutionName,
  });

  // Step 2: Emit `bank.enrollment.created` domain event so the RabbitMQ Sync Consumer pulls initial data asynchronously
  try {
    await eventBus.publishEvent(
      eventBus.DomainEvents.BANK_ENROLLMENT_CREATED,
      {
        userId,
        enrollmentId: enrollment.enrollmentId,
        institutionName: enrollment.institutionName || null,
        source: 'enrollment',
      },
      { priority: queueService.SyncJobPriority.High }
    );
  } catch {
    // Allow enrollment save to succeed even if RabbitMQ is temporarily unreachable
  }

  return {
    id: enrollment.id,
    enrollmentId: enrollment.enrollmentId,
    institutionName: enrollment.institutionName,
    syncCursor: enrollment.syncCursor || null,
  };
}

// Trigger Sync Worker for one enrollment or all user enrollments (POST /transactions/sync)
async function syncUserTransactions(
  userId,
  enrollmentId = null,
  options: { timeZone?: string } = {}
) {
  if (enrollmentId) {
    const enrollment = await db.Enrollment.findOne({
      where: { enrollmentId, userId },
    });
    if (!enrollment) {
      return null;
    }
    const accounts = await syncWorker.syncEnrollmentData(enrollment, userId);
    await budgetAlerts.evaluateBudgetThresholdsSafely(
      userId,
      {
        action: 'sync.manual',
        enrollmentId: enrollment.enrollmentId,
      },
      { timeZone: options.timeZone }
    );
    return [
      {
        enrollmentId: enrollment.enrollmentId,
        institutionName: enrollment.institutionName,
        syncCursor: enrollment.syncCursor,
        accountsSynced: accounts.length,
      },
    ];
  }

  const synced = await syncWorker.syncAllUserEnrollments(userId);
  if (Array.isArray(synced) && synced.length > 0) {
    await budgetAlerts.evaluateBudgetThresholdsSafely(
      userId,
      {
        action: 'sync.manual',
      },
      { timeZone: options.timeZone }
    );
  }
  return synced;
}

// List all connected bank institutions (enrollments) for a user
async function listEnrollments(userId) {
  return await db.Enrollment.findAll({
    where: { userId },
    attributes: ['id', 'enrollmentId', 'institutionName', 'syncCursor', 'createdAt'],
    order: [['createdAt', 'DESC']],
  });
}

// Get all accounts + balances from the App Database (GET /accounts)
async function listStoredAccounts(userId, enrollmentId = null) {
  const storedAccounts = await db.Account.findAll({
    where: { userId },
    order: [['createdAt', 'ASC']],
  });

  const results = [];
  for (let i = 0; i < storedAccounts.length; i++) {
    const a = storedAccounts[i];
    if (enrollmentId && a.enrollmentId !== enrollmentId) {
      continue;
    }

    const balance = parseFloat(a.balance) || 0;
    const accountType = (a.type || '').toLowerCase();
    const isAsset =
      accountType === 'depository' ||
      accountType === 'deposit' ||
      accountType === 'investment' ||
      (accountType !== 'credit' && accountType !== 'loan' && balance >= 0);

    results.push({
      id: a.accountId,
      accountId: a.accountId,
      enrollmentId: a.enrollmentId,
      name: a.name,
      lastFour: a.lastFour,
      type: a.type,
      subtype: a.subtype,
      institutionName: a.institutionName || 'Bank',
      balance: roundToCents(balance),
      syncCursor: a.syncCursor || null,
      isAsset,
    });
  }

  return results;
}

const DEFAULT_TRANSACTION_PAGE_LIMIT = 50;
const MAX_TRANSACTION_PAGE_LIMIT = 200;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encodeTransactionCursor(date: string, id: string): string {
  return Buffer.from(JSON.stringify({ date, id }), 'utf8').toString('base64url');
}

function decodeTransactionCursor(cursor: unknown): { date: string; id: string } | null {
  if (!cursor || typeof cursor !== 'string') {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      parsed &&
      typeof parsed.date === 'string' &&
      ISO_DATE_RE.test(parsed.date) &&
      typeof parsed.id === 'string' &&
      UUID_RE.test(parsed.id)
    ) {
      return { date: parsed.date, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

// Get a paginated page of persisted transactions from PostgreSQL (GET /transactions)
// Pushes filtering, date range bounds, and keyset cursor pagination into SQL
async function listStoredTransactionsPage(userId, filters: Record<string, any> = {}) {
  const requestedLimit = parseInt(filters.limit ?? filters.count, 10);
  const limit =
    Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.min(requestedLimit, MAX_TRANSACTION_PAGE_LIMIT)
      : DEFAULT_TRANSACTION_PAGE_LIMIT;

  const where: Record<string | symbol, any> = { userId };

  if (filters.enrollmentId) {
    where.enrollmentId = String(filters.enrollmentId);
  }
  if (filters.institutionName) {
    where.institutionName = String(filters.institutionName);
  }
  if (filters.accountId) {
    where.accountId = String(filters.accountId);
  }

  const dateBounds: Record<symbol, string> = {};
  if (filters.startDate && ISO_DATE_RE.test(String(filters.startDate))) {
    dateBounds[Op.gte] = String(filters.startDate);
  }
  if (filters.endDate && ISO_DATE_RE.test(String(filters.endDate))) {
    dateBounds[Op.lte] = String(filters.endDate);
  }
  if (Object.getOwnPropertySymbols(dateBounds).length > 0) {
    where.date = dateBounds;
  }

  const decodedCursor = decodeTransactionCursor(filters.cursor);
  if (decodedCursor) {
    where[Op.or] = [
      { date: { [Op.lt]: decodedCursor.date } },
      {
        date: decodedCursor.date,
        id: { [Op.lt]: decodedCursor.id },
      },
    ];
  }

  // Fetch limit + 1 rows so we know whether another page exists without a COUNT(*) query
  const rows = await db.Transaction.findAll({
    where,
    order: [
      ['date', 'DESC'],
      ['id', 'DESC'],
    ],
    limit: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
  const nextCursor = hasMore && lastRow ? encodeTransactionCursor(lastRow.date, lastRow.id) : null;

  const transactions = pageRows.map((t) => ({
    ...serializeTransaction(t),
    category: t.category || 'Uncategorized',
    institutionName: t.institutionName || 'Bank',
  }));

  return {
    transactions,
    nextCursor,
    hasMore,
    limit,
  };
}

// Convenience wrapper returning just the transaction list (preserves existing service callers)
async function listStoredTransactions(userId, filters: Record<string, any> = {}) {
  const page = await listStoredTransactionsPage(userId, filters);
  return page.transactions;
}

// Sync and return bank accounts for a specific enrollment
async function getAccountsForEnrollment(userId, enrollmentId, options: { timeZone?: string } = {}) {
  const enrollment = await db.Enrollment.findOne({
    where: { enrollmentId, userId },
  });

  if (!enrollment) {
    return null;
  }

  const accounts = await syncWorker.syncEnrollmentData(enrollment, userId);
  await budgetAlerts.evaluateBudgetThresholdsSafely(
    userId,
    {
      action: 'sync.enrollment_accounts',
      enrollmentId: enrollment.enrollmentId,
    },
    { timeZone: options.timeZone }
  );
  return accounts;
}

// Get live balance for a specific bank account from Plaid
async function getBalancesForAccount(userId, enrollmentId, accountId) {
  const enrollment = await db.Enrollment.findOne({
    where: { enrollmentId, userId },
  });

  if (!enrollment) {
    return null;
  }

  const accessToken = secretsVault.decryptToken(enrollment.accessToken);
  return await bankAdapter.getBalances(accessToken, accountId);
}

// Get live transactions for a specific bank account from Plaid
async function getTransactionsForAccount(
  userId,
  enrollmentId,
  accountId,
  params: Record<string, any> = {}
) {
  const enrollment = await db.Enrollment.findOne({
    where: { enrollmentId, userId },
  });

  if (!enrollment) {
    return null;
  }

  const accessToken = secretsVault.decryptToken(enrollment.accessToken);
  return await bankAdapter.getTransactions(accessToken, accountId, params);
}

// Calculate net worth from persisted accounts in PostgreSQL
async function getNetWorth(userId) {
  const storedAccounts = await listStoredAccounts(userId);

  let totalAssets = 0;
  let totalLiabilities = 0;
  const accountList = [];

  for (let i = 0; i < storedAccounts.length; i++) {
    const a = storedAccounts[i];
    const balance = parseFloat(a.balance) || 0;
    const accountType = (a.type || '').toLowerCase();
    const isAsset =
      accountType === 'depository' || accountType === 'deposit' || accountType === 'investment';
    const isLiability = accountType === 'credit' || accountType === 'loan';

    if (isAsset) {
      totalAssets += balance;
    } else if (isLiability) {
      totalLiabilities += Math.abs(balance);
    } else if (balance >= 0) {
      totalAssets += balance;
    } else {
      totalLiabilities += Math.abs(balance);
    }

    accountList.push({
      id: a.id,
      enrollmentId: a.enrollmentId,
      name: a.name,
      lastFour: a.lastFour,
      type: a.type,
      subtype: a.subtype,
      institutionName: a.institutionName,
      balance: roundToCents(balance),
      isAsset,
    });
  }

  const netWorth = roundToCents(totalAssets - totalLiabilities);

  return {
    netWorth,
    totalAssets: roundToCents(totalAssets),
    totalLiabilities: roundToCents(totalLiabilities),
    accounts: accountList,
  };
}

function formatLocalDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// Compute monthly dashboard summary using PostgreSQL SQL aggregation (DATE_TRUNC + FILTER)
// YTD is defined as Jan 1 of the current calendar year through today (DATE_TRUNC('year', CURRENT_DATE)).
async function getDashboardSummary(userId, monthsBack = 3) {
  const now = new Date();
  const startDate = new Date(now.getFullYear(), now.getMonth() - monthsBack, 1);
  const endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const currentMonthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0);

  const startStr = formatLocalDate(startDate);
  const endStr = formatLocalDate(endDate);
  const currentMonthStartStr = formatLocalDate(currentMonthStart);
  const currentMonthEndStr = formatLocalDate(currentMonthEnd);
  const lastMonthStartStr = formatLocalDate(lastMonthStart);
  const lastMonthEndStr = formatLocalDate(lastMonthEnd);

  const [monthlyRows, quickStatsRows, categoryRows, recentRows] = await Promise.all([
    // 1. Monthly income vs net expenses (excluding Transfers; refunds reduce spending)
    db.sequelize.query(
      `
      SELECT
        TO_CHAR(DATE_TRUNC('month', "date"), 'YYYY-MM') AS "month",
        COALESCE(SUM("amount") FILTER (WHERE "category" = 'Income'), 0) AS "income",
        COALESCE(SUM(-"amount") FILTER (WHERE COALESCE(NULLIF("category", ''), 'Other') NOT IN ('Income', 'Transfer')), 0) AS "expenses"
      FROM "transactions"
      WHERE "user_id" = :userId
        AND "date" >= :startDate
        AND "date" <= :endDate
      GROUP BY DATE_TRUNC('month', "date")
      ORDER BY DATE_TRUNC('month', "date") ASC
      `,
      {
        replacements: { userId, startDate: startStr, endDate: endStr },
        type: QueryTypes.SELECT,
      }
    ) as Promise<Array<{ month: string; income: string; expenses: string }>>,

    // 2. Single-pass conditional aggregation for this month, last month, and calendar YTD (Jan 1..today)
    db.sequelize.query(
      `
      SELECT
        COALESCE(SUM("amount") FILTER (WHERE "date" >= :currentMonthStart AND "date" <= :currentMonthEnd AND "category" = 'Income'), 0) AS "thisMonthIncome",
        COALESCE(SUM(-"amount") FILTER (WHERE "date" >= :currentMonthStart AND "date" <= :currentMonthEnd AND COALESCE(NULLIF("category", ''), 'Other') NOT IN ('Income', 'Transfer')), 0) AS "thisMonthExpenses",
        COALESCE(SUM("amount") FILTER (WHERE "date" >= :lastMonthStart AND "date" <= :lastMonthEnd AND "category" = 'Income'), 0) AS "lastMonthIncome",
        COALESCE(SUM(-"amount") FILTER (WHERE "date" >= :lastMonthStart AND "date" <= :lastMonthEnd AND COALESCE(NULLIF("category", ''), 'Other') NOT IN ('Income', 'Transfer')), 0) AS "lastMonthExpenses",
        COALESCE(SUM("amount") FILTER (WHERE "date" >= DATE_TRUNC('year', CURRENT_DATE)::date AND "date" <= CURRENT_DATE AND "category" = 'Income'), 0) AS "ytdIncome",
        COALESCE(SUM(-"amount") FILTER (WHERE "date" >= DATE_TRUNC('year', CURRENT_DATE)::date AND "date" <= CURRENT_DATE AND COALESCE(NULLIF("category", ''), 'Other') NOT IN ('Income', 'Transfer')), 0) AS "ytdExpenses"
      FROM "transactions"
      WHERE "user_id" = :userId
        AND "date" >= LEAST(:lastMonthStart::date, DATE_TRUNC('year', CURRENT_DATE)::date)
        AND "date" <= GREATEST(:currentMonthEnd::date, CURRENT_DATE)
      `,
      {
        replacements: {
          userId,
          currentMonthStart: currentMonthStartStr,
          currentMonthEnd: currentMonthEndStr,
          lastMonthStart: lastMonthStartStr,
          lastMonthEnd: lastMonthEndStr,
        },
        type: QueryTypes.SELECT,
      }
    ) as Promise<
      Array<{
        thisMonthIncome: string;
        thisMonthExpenses: string;
        lastMonthIncome: string;
        lastMonthExpenses: string;
        ytdIncome: string;
        ytdExpenses: string;
      }>
    >,

    // 3. Net spending by category for current month (excluding Income & Transfer; refunds reduce spending)
    db.sequelize.query(
      `
      SELECT
        COALESCE(NULLIF("category", ''), 'Other') AS "category",
        COALESCE(SUM(-"amount"), 0) AS "amount"
      FROM "transactions"
      WHERE "user_id" = :userId
        AND "date" >= :currentMonthStart
        AND "date" <= :currentMonthEnd
        AND COALESCE(NULLIF("category", ''), 'Other') NOT IN ('Income', 'Transfer')
      GROUP BY COALESCE(NULLIF("category", ''), 'Other')
      HAVING COALESCE(SUM(-"amount"), 0) <> 0
      ORDER BY "amount" DESC
      `,
      {
        replacements: {
          userId,
          currentMonthStart: currentMonthStartStr,
          currentMonthEnd: currentMonthEndStr,
        },
        type: QueryTypes.SELECT,
      }
    ) as Promise<Array<{ category: string; amount: string }>>,

    // 4. Recent 50 transactions using the composite (user_id, date DESC, id DESC) index
    db.Transaction.findAll({
      where: {
        userId,
        date: { [Op.gte]: startStr, [Op.lte]: endStr },
      },
      order: [
        ['date', 'DESC'],
        ['id', 'DESC'],
      ],
      limit: 50,
    }),
  ]);

  const incomeVsExpenses = monthlyRows.map((row) => ({
    month: row.month,
    income: roundToCents(parseFloat(row.income) || 0),
    expenses: roundToCents(parseFloat(row.expenses) || 0),
  }));

  const spendingByCategory = categoryRows.map((row) => ({
    category: row.category,
    amount: roundToCents(parseFloat(row.amount) || 0),
  }));

  const recentTransactions = recentRows.map((t) => ({
    ...serializeTransaction(t),
    category: t.category || 'Uncategorized',
  }));

  const stats = quickStatsRows[0];
  const thisMonthIncome = parseFloat(stats?.thisMonthIncome) || 0;
  const thisMonthExpenses = parseFloat(stats?.thisMonthExpenses) || 0;
  const lastMonthIncome = parseFloat(stats?.lastMonthIncome) || 0;
  const lastMonthExpenses = parseFloat(stats?.lastMonthExpenses) || 0;
  const ytdIncome = parseFloat(stats?.ytdIncome) || 0;
  const ytdExpenses = parseFloat(stats?.ytdExpenses) || 0;

  const momIncomeChange =
    lastMonthIncome > 0 ? ((thisMonthIncome - lastMonthIncome) / lastMonthIncome) * 100 : 0;
  const momExpensesChange =
    lastMonthExpenses > 0 ? ((thisMonthExpenses - lastMonthExpenses) / lastMonthExpenses) * 100 : 0;

  return {
    incomeVsExpenses,
    spendingByCategory,
    recentTransactions,
    quickStats: {
      thisMonthIncome: roundToCents(thisMonthIncome),
      thisMonthExpenses: roundToCents(thisMonthExpenses),
      lastMonthIncome: roundToCents(lastMonthIncome),
      lastMonthExpenses: roundToCents(lastMonthExpenses),
      ytdIncome: roundToCents(ytdIncome),
      ytdExpenses: roundToCents(ytdExpenses),
      momIncomeChangePct: Math.round(momIncomeChange * 10) / 10,
      momExpensesChangePct: Math.round(momExpensesChange * 10) / 10,
    },
  };
}

// Disconnect bank connection and purge cached accounts and transactions
async function deleteEnrollment(userId, enrollmentId) {
  return await disconnectHandler.disconnectInstitution(userId, enrollmentId);
}

// TODO: Send a personal finance summary digest to the user's verified profile email
async function sendFinanceSummaryToUserEmail(userId) {
  // TODO: Wire this up to a scheduled job or user-triggered endpoint once the email digest template
  // in emailService.sendFinanceSummaryEmail() is finalized.
  const user = await db.User.findByPk(userId);
  if (!user || !user.email) {
    return { sent: false, reason: 'User does not have a verified email address on their profile' };
  }

  const netWorth = await getNetWorth(userId);
  const dashboardSummary = await getDashboardSummary(userId, 1);

  return await emailService.sendFinanceSummaryEmail(user.email, {
    netWorth,
    dashboardSummary,
  });
}

export = {
  encryptToken: secretsVault.encryptToken,
  decryptToken: secretsVault.decryptToken,
  syncEnrollmentData: syncWorker.syncEnrollmentData,
  syncAllUserEnrollments: syncWorker.syncAllUserEnrollments,
  getConnectConfig,
  createLinkToken,
  createEnrollment,
  syncUserTransactions,
  listEnrollments,
  listCategories,
  listStoredAccounts,
  listStoredTransactions,
  listStoredTransactionsPage,
  updateTransaction,
  getAccountsForEnrollment,
  getBalancesForAccount,
  getTransactionsForAccount,
  getNetWorth,
  getDashboardSummary,
  deleteEnrollment,
  sendFinanceSummaryToUserEmail,
};
