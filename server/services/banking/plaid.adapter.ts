import type { Plaid } from 'plaid';
import envConfigModule = require('../../config/env.config');
const { getPlaidEnvironment } = envConfigModule;
import { mapPlaidCategoryToCanonical, TransactionLocation } from '../categorization';

type PlaidAccountInput = Omit<Partial<Plaid.AccountBase>, 'balances'> & {
  id?: string;
  last_four?: string;
  balances?: Partial<Plaid.AccountBalance>;
};

type PlaidTransactionInput = Omit<
  Partial<Plaid.Transaction>,
  'personal_finance_category' | 'location'
> & {
  id?: string;
  description?: string;
  personal_finance_category?: Partial<Plaid.PersonalFinanceCategory> | null;
  location?: Partial<Plaid.Location> | null;
  details?: { category?: string };
};

interface NormalizedPlaidTransaction {
  id?: string;
  transaction_id?: string;
  pending_transaction_id: string | null;
  account_id?: string;
  date?: string;
  description: string;
  raw_description?: string;
  plaid_merchant_name?: string | null;
  plaid_category?: string | null;
  plaid_detailed_category?: string | null;
  location?: TransactionLocation | null;
  pending?: boolean;
  amount: number;
  category: string;
}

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

// Extract normalized location metadata from a Plaid transaction when present
function extractPlaidLocation(loc?: Partial<Plaid.Location> | null): TransactionLocation | null {
  if (!loc || typeof loc !== 'object') {
    return null;
  }
  const normalized: TransactionLocation = {
    address: loc.address || null,
    city: loc.city || null,
    region: loc.region || null,
    postalCode: loc.postal_code || null,
    country: loc.country || null,
    lat: typeof loc.lat === 'number' ? loc.lat : null,
    lon: typeof loc.lon === 'number' ? loc.lon : null,
  };
  const hasAny = Object.values(normalized).some((v) => v !== null && v !== '');
  return hasAny ? normalized : null;
}

// Normalize a Plaid transaction object.
// In Plaid, positive amounts are expenses (outflows) and negative amounts are income (inflows).
// Our app stores income as positive (+) and expenses as negative (-).
function normalizeTransaction(txn: PlaidTransactionInput): NormalizedPlaidTransaction {
  const rawAmount = parseFloat(String(txn.amount ?? 0)) || 0;
  const rawDescription = txn.name || txn.description || txn.merchant_name || 'Transaction';
  const plaidMerchantName = txn.merchant_name || null;
  const plaidCategory =
    txn.personal_finance_category?.primary ||
    (Array.isArray(txn.category) && txn.category.length > 0 ? txn.category[0] : null) ||
    txn.details?.category ||
    null;
  const plaidDetailedCategory = txn.personal_finance_category?.detailed || null;

  return {
    id: txn.transaction_id || txn.id,
    transaction_id: txn.transaction_id || txn.id,
    pending_transaction_id: txn.pending_transaction_id || null,
    account_id: txn.account_id,
    date: txn.date || txn.authorized_date,
    description: plaidMerchantName || rawDescription,
    raw_description: rawDescription,
    plaid_merchant_name: plaidMerchantName,
    plaid_category: plaidCategory,
    plaid_detailed_category: plaidDetailedCategory,
    location: extractPlaidLocation(txn.location),
    pending: Boolean(txn.pending),
    amount: rawAmount === 0 ? 0 : -rawAmount,
    category: mapPlaidCategoryToCanonical(plaidCategory, plaidDetailedCategory),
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
