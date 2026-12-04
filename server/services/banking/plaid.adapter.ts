import type { Plaid } from 'plaid';
import envConfigModule = require('../../config/env.config');
const { getPlaidEnvironment } = envConfigModule;

type PlaidAccountInput = Omit<Partial<Plaid.AccountBase>, 'balances'> & {
  id?: string;
  last_four?: string;
  balances?: Partial<Plaid.AccountBalance>;
};

type PlaidTransactionInput = Omit<Partial<Plaid.Transaction>, 'personal_finance_category'> & {
  id?: string;
  description?: string;
  personal_finance_category?: Partial<Plaid.PersonalFinanceCategory> | null;
  details?: { category?: string };
};

interface NormalizedPlaidAccount {
  id?: string;
  account_id?: string;
  name: string;
  last_four: string;
  type: Plaid.AccountType | string;
  subtype: Plaid.AccountSubtype | string;
  balances: Partial<Plaid.AccountBalance>;
  institution?: { name?: string };
}

// ============================================================================
// PLAID API ADAPTER
// Handles all HTTPS requests to Plaid API (sandbox, development, production)
// using native Web Standards fetch() with PLAID_CLIENT_ID and PLAID_SECRET.
// ============================================================================

const PLAID_ENVIRONMENTS = {
  sandbox: 'https://sandbox.plaid.com',
  development: 'https://development.plaid.com',
  production: 'https://production.plaid.com',
};

const PLAID_VERSION = '2020-09-14';

// Return current Plaid environment name (supports sandbox & development in localhost dev)
function getEnvironment() {
  const env = getPlaidEnvironment();
  return PLAID_ENVIRONMENTS[env] ? env : 'sandbox';
}

// Return Plaid base URL for the active environment
function getBaseUrl() {
  const env = getEnvironment();
  return PLAID_ENVIRONMENTS[env];
}

// Check whether Plaid API credentials are configured
function isConfigured() {
  return Boolean(process.env.PLAID_CLIENT_ID && process.env.PLAID_SECRET);
}

// Return public Plaid configuration for the client
function getConnectConfig() {
  return {
    plaidConfigured: isConfigured(),
    plaidEnvironment: getEnvironment(),
    products: (process.env.PLAID_PRODUCTS || 'transactions')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean),
    countryCodes: (process.env.PLAID_COUNTRY_CODES || 'US')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean),
  };
}

// Make an authenticated POST request to the Plaid API using native fetch()
async function plaidRequest(endpoint, body: Record<string, any> = {}) {
  const clientId = (process.env.PLAID_CLIENT_ID || '').trim();
  const secret = (process.env.PLAID_SECRET || '').trim();

  if (!clientId || !secret || clientId.startsWith('your_') || secret.startsWith('your_')) {
    const err: any = new Error(
      'Plaid API credentials are not configured. Set real PLAID_CLIENT_ID and PLAID_SECRET values in server/.env (from https://dashboard.plaid.com/developers/keys).'
    );
    err.statusCode = 503;
    throw err;
  }

  if (!clientId || !secret) {
    throw new Error('Plaid credentials (PLAID_CLIENT_ID and PLAID_SECRET) are required.');
  }

  const baseUrl = getBaseUrl();
  const fullUrl = endpoint.startsWith('http')
    ? endpoint
    : `${baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;

  const response = await fetch(fullUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Plaid-Version': PLAID_VERSION,
    },
    body: JSON.stringify({
      client_id: clientId,
      secret: secret,
      ...body,
    }),
  });

  const rawData = await response.text();
  let parsed = null;
  if (rawData) {
    try {
      parsed = JSON.parse(rawData);
    } catch {
      if (!response.ok) {
        throw new Error(rawData || `Plaid API error code: ${response.status}`);
      }
      throw new Error(`Invalid JSON response from Plaid API (${response.status})`);
    }
  }

  if (response.ok) {
    return parsed;
  }

  const errorMsg =
    parsed?.error_message ||
    parsed?.display_message ||
    parsed?.error_code ||
    `Plaid API error code: ${response.status}`;
  throw new Error(errorMsg);
}

// Normalize a Plaid account object into the shape expected by the app
function normalizeAccount(plaidAccount: PlaidAccountInput): NormalizedPlaidAccount {
  return {
    id: plaidAccount.account_id || plaidAccount.id,
    account_id: plaidAccount.account_id || plaidAccount.id,
    name: plaidAccount.name || plaidAccount.official_name || 'Account',
    last_four: plaidAccount.mask || plaidAccount.last_four || '',
    type: (plaidAccount.type || 'depository') as Plaid.AccountType | string,
    subtype: (plaidAccount.subtype || '') as Plaid.AccountSubtype | string,
    balances: plaidAccount.balances || {},
  };
}

// Format human-readable category from Plaid's personal_finance_category or legacy category array
function formatPlaidCategory(txn: PlaidTransactionInput) {
  if (txn.personal_finance_category?.primary) {
    return txn.personal_finance_category.primary
      .toLowerCase()
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }
  if (Array.isArray(txn.category) && txn.category.length > 0) {
    return txn.category[0];
  }
  return txn.details?.category || 'Uncategorized';
}

// Normalize a Plaid transaction object.
// In Plaid, positive amounts are expenses (outflows) and negative amounts are income (inflows).
// Our app stores income as positive (+) and expenses as negative (-).
function normalizeTransaction(txn: PlaidTransactionInput) {
  const rawAmount = parseFloat(String(txn.amount ?? 0)) || 0;
  return {
    id: txn.transaction_id || txn.id,
    transaction_id: txn.transaction_id || txn.id,
    pending_transaction_id: txn.pending_transaction_id || null,
    account_id: txn.account_id,
    date: txn.date || txn.authorized_date,
    description: txn.merchant_name || txn.name || txn.description || 'Transaction',
    amount: rawAmount === 0 ? 0 : -rawAmount,
    category: formatPlaidCategory(txn),
  };
}

interface LinkTokenUserOptions {
  email?: string | null;
  phone?: string | null;
}

// Create a Link token for Plaid Link initialization in the browser
async function createLinkToken(
  userId,
  userOptions?: LinkTokenUserOptions
): Promise<Plaid.LinkTokenCreateResponse> {
  const config = getConnectConfig();
  const webhookUrl = (process.env.PLAID_WEBHOOK_URL || '').trim();
  const phone = typeof userOptions?.phone === 'string' ? userOptions.phone.trim() : '';
  const email = typeof userOptions?.email === 'string' ? userOptions.email.trim() : '';
  const user: Plaid.LinkTokenCreateRequestUser = {
    client_user_id: String(userId),
    ...(phone ? { phone_number: phone } : {}),
    ...(email ? { email_address: email } : {}),
  };

  return await plaidRequest('/link/token/create', {
    user,
    client_name: process.env.PLAID_CLIENT_NAME || 'Budget App',
    products: config.products,
    country_codes: config.countryCodes,
    language: 'en',
    ...(webhookUrl ? { webhook: webhookUrl } : {}),
  });
}

// Fetch Plaid webhook verification JWK for validating Plaid-Verification JWT signatures
async function getWebhookVerificationKey(keyId) {
  const response = await plaidRequest('/webhook_verification_key/get', {
    key_id: keyId,
  });
  return response?.key || null;
}

// Exchange a Plaid Link public_token for a permanent access_token and item_id
async function exchangePublicToken(publicToken): Promise<Plaid.ItemPublicTokenExchangeResponse> {
  return await plaidRequest('/item/public_token/exchange', {
    public_token: publicToken,
  });
}

// Fetch accounts (and included balances) for an Item
async function getAccounts(accessToken): Promise<NormalizedPlaidAccount[]> {
  const response: { accounts?: Plaid.AccountBase[] } = await plaidRequest('/accounts/get', {
    access_token: accessToken,
  });
  const accounts = Array.isArray(response?.accounts) ? response.accounts : [];
  return accounts.map(normalizeAccount);
}

// Fetch live balances for a specific account
async function getBalances(accessToken, accountId) {
  const options = accountId ? { account_ids: [accountId] } : undefined;
  const response = await plaidRequest('/accounts/balance/get', {
    access_token: accessToken,
    ...(options ? { options } : {}),
  });
  const accounts = Array.isArray(response?.accounts) ? response.accounts : [];
  const match = accountId
    ? accounts.find((a) => a.account_id === accountId) || accounts[0]
    : accounts[0];

  if (!match) {
    return { current: 0, available: 0 };
  }

  return {
    account_id: match.account_id,
    current: match.balances?.current ?? 0,
    available: match.balances?.available ?? match.balances?.current ?? 0,
    ledger: match.balances?.current ?? 0,
    iso_currency_code: match.balances?.iso_currency_code || 'USD',
  };
}

// Incremental transaction sync using Plaid's cursor-based /transactions/sync API
async function syncTransactions(accessToken, cursor = null, count = 250) {
  const body: Record<string, any> = {
    access_token: accessToken,
    count,
  };
  if (cursor) {
    body.cursor = cursor;
  }

  const response: Partial<Plaid.TransactionsSyncResponse> = await plaidRequest(
    '/transactions/sync',
    body
  );
  const added = Array.isArray(response?.added) ? response.added.map(normalizeTransaction) : [];
  const modified = Array.isArray(response?.modified)
    ? response.modified.map(normalizeTransaction)
    : [];
  const removed = Array.isArray(response?.removed)
    ? response.removed.map((r) => r.transaction_id).filter(Boolean)
    : [];

  return {
    added,
    modified,
    removed,
    nextCursor: response?.next_cursor || cursor || null,
    hasMore: Boolean(response?.has_more),
  };
}

// Fetch transactions for a specific account via /transactions/get
async function getTransactions(accessToken, accountId, params: Record<string, any> = {}) {
  const now = new Date();
  const defaultStart = new Date(now.getFullYear() - 1, now.getMonth(), 1)
    .toISOString()
    .slice(0, 10);
  const defaultEnd = now.toISOString().slice(0, 10);

  const startDate = params.start_date || defaultStart;
  const endDate = params.end_date || defaultEnd;
  const count = parseInt(params.count, 10) || 100;

  const options: Record<string, any> = { count };
  if (accountId) {
    options.account_ids = [accountId];
  }

  const response = await plaidRequest('/transactions/get', {
    access_token: accessToken,
    start_date: startDate,
    end_date: endDate,
    options,
  });

  const txns = Array.isArray(response?.transactions) ? response.transactions : [];
  return txns.map(normalizeTransaction);
}

// Remove an Item (disconnect bank enrollment) at Plaid
async function deleteEnrollment(accessToken) {
  return await plaidRequest('/item/remove', {
    access_token: accessToken,
  });
}

export = {
  getEnvironment,
  getBaseUrl,
  isConfigured,
  getConnectConfig,
  plaidRequest,
  normalizeAccount,
  normalizeTransaction,
  createLinkToken,
  getWebhookVerificationKey,
  exchangePublicToken,
  getAccounts,
  getBalances,
  syncTransactions,
  getTransactions,
  deleteEnrollment,
};
