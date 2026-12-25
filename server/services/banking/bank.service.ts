import { Op } from 'sequelize';
import db = require('../../models');
import bankAdapter = require('./plaid.adapter');
import secretsVault = require('./secrets.vault');
import syncWorker = require('./sync.worker');
import disconnectHandler = require('./disconnect.handler');
import emailService = require('../communications/email.service');
import eventBus = require('../events/eventBus.service');
import queueService = require('../jobs/queue.service');

// ============================================================================
// BANK SERVICE (API SERVER BUSINESS LOGIC)
// Coordinates the Secrets Vault, Sync Worker, Disconnect Handler, and App DB.
// Written with simple loops and step-by-step logic.
// ============================================================================

// Round a number to 2 decimal places (cents)
function roundToCents(amount) {
  return Math.round(amount * 100) / 100;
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
async function syncUserTransactions(userId, enrollmentId = null) {
  if (enrollmentId) {
    const enrollment = await db.Enrollment.findOne({
      where: { enrollmentId, userId },
    });
    if (!enrollment) {
      return null;
    }
    const accounts = await syncWorker.syncEnrollmentData(enrollment, userId);
    return [
      {
        enrollmentId: enrollment.enrollmentId,
        institutionName: enrollment.institutionName,
        syncCursor: enrollment.syncCursor,
        accountsSynced: accounts.length,
      },
    ];
  }

  return await syncWorker.syncAllUserEnrollments(userId);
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
    id: t.transactionId,
    transactionId: t.transactionId,
    accountId: t.accountId,
    enrollmentId: t.enrollmentId,
    date: t.date,
    description: t.description,
    amount: parseFloat(t.amount) || 0,
    category: t.category || 'Uncategorized',
    accountName: t.accountName,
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
async function getAccountsForEnrollment(userId, enrollmentId) {
  const enrollment = await db.Enrollment.findOne({
    where: { enrollmentId, userId },
  });

  if (!enrollment) {
    return null;
  }

  const accounts = await syncWorker.syncEnrollmentData(enrollment, userId);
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

// Compute monthly dashboard summary from persisted transactions in PostgreSQL
async function getDashboardSummary(userId, monthsBack = 3) {
  const storedTransactions = await db.Transaction.findAll({
    where: { userId },
  });

  const now = new Date();
  const startDate = new Date(now.getFullYear(), now.getMonth() - monthsBack, 1);
  const endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const startStr = startDate.toISOString().slice(0, 10);
  const endStr = endDate.toISOString().slice(0, 10);

  // Step 1: Filter transactions within the requested date window
  const allTransactions = [];
  for (let i = 0; i < storedTransactions.length; i++) {
    const t = storedTransactions[i];
    if (t.date >= startStr && t.date <= endStr) {
      allTransactions.push(t);
    }
  }

  // Step 2: Group income and expenses by month
  const incomeByMonth = {};
  const expensesByMonth = {};

  for (let i = 0; i < allTransactions.length; i++) {
    const t = allTransactions[i];
    const amount = parseFloat(t.amount) || 0;
    const month = (t.date || '').slice(0, 7);

    if (!month) continue;

    if (amount > 0) {
      incomeByMonth[month] = (incomeByMonth[month] || 0) + amount;
    } else {
      expensesByMonth[month] = (expensesByMonth[month] || 0) + Math.abs(amount);
    }
  }

  const monthSet = new Set<string>();
  for (const month of Object.keys(incomeByMonth)) {
    monthSet.add(month);
  }
  for (const month of Object.keys(expensesByMonth)) {
    monthSet.add(month);
  }
  const allMonths = Array.from(monthSet).sort();

  const incomeVsExpenses = [];
  for (let i = 0; i < allMonths.length; i++) {
    const m = allMonths[i];
    incomeVsExpenses.push({
      month: m,
      income: roundToCents(incomeByMonth[m] || 0),
      expenses: roundToCents(expensesByMonth[m] || 0),
    });
  }

  // Step 3: Calculate spending by category for current month (matching local startDate/endDate)
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const categoryTotals = {};

  for (let i = 0; i < allTransactions.length; i++) {
    const t = allTransactions[i];
    const month = (t.date || '').slice(0, 7);
    if (month !== currentMonth) continue;

    const amount = parseFloat(t.amount) || 0;
    if (amount >= 0) continue;

    const category = t.category || 'Uncategorized';
    categoryTotals[category] = (categoryTotals[category] || 0) + Math.abs(amount);
  }

  const spendingByCategory = [];
  const catKeys = Object.keys(categoryTotals);
  for (let i = 0; i < catKeys.length; i++) {
    const cat = catKeys[i];
    spendingByCategory.push({
      category: cat,
      amount: roundToCents(categoryTotals[cat]),
    });
  }
  spendingByCategory.sort((a, b) => b.amount - a.amount);

  // Step 4: Recent transactions (most recent 50 so per-institution filtering has plenty of items)
  allTransactions.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const recentTransactions = [];
  const maxRecent = Math.min(allTransactions.length, 50);

  for (let i = 0; i < maxRecent; i++) {
    const t = allTransactions[i];
    recentTransactions.push({
      id: t.transactionId,
      enrollmentId: t.enrollmentId,
      accountId: t.accountId,
      date: t.date,
      description: t.description,
      amount: parseFloat(t.amount) || 0,
      category: t.category || 'Uncategorized',
      accountName: t.accountName,
      institutionName: t.institutionName || null,
    });
  }

  // Step 5: Quick stats (this month, last month, YTD)
  const lastMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastMonth = `${lastMonthDate.getFullYear()}-${String(lastMonthDate.getMonth() + 1).padStart(2, '0')}`;
  const thisYear = String(now.getFullYear());

  const thisMonthIncome = incomeByMonth[currentMonth] || 0;
  const thisMonthExpenses = expensesByMonth[currentMonth] || 0;
  const lastMonthIncome = incomeByMonth[lastMonth] || 0;
  const lastMonthExpenses = expensesByMonth[lastMonth] || 0;

  let ytdIncome = 0;
  let ytdExpenses = 0;
  for (let i = 0; i < allMonths.length; i++) {
    const m = allMonths[i];
    if (m.startsWith(thisYear)) {
      ytdIncome += incomeByMonth[m] || 0;
      ytdExpenses += expensesByMonth[m] || 0;
    }
  }

  let momIncomeChange = 0;
  if (lastMonthIncome > 0) {
    momIncomeChange = ((thisMonthIncome - lastMonthIncome) / lastMonthIncome) * 100;
  }

  let momExpensesChange = 0;
  if (lastMonthExpenses > 0) {
    momExpensesChange = ((thisMonthExpenses - lastMonthExpenses) / lastMonthExpenses) * 100;
  }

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
  listStoredAccounts,
  listStoredTransactions,
  listStoredTransactionsPage,
  getAccountsForEnrollment,
  getBalancesForAccount,
  getTransactionsForAccount,
  getNetWorth,
  getDashboardSummary,
  deleteEnrollment,
  sendFinanceSummaryToUserEmail,
};
