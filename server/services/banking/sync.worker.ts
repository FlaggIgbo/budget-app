import crypto = require('node:crypto');
import type { Plaid } from 'plaid';
import { createClient } from 'redis';
import db = require('../../models');
import bankAdapter = require('./plaid.adapter');
import secretsVault = require('./secrets.vault');
import envConfigModule = require('../../config/env.config');
const { getEnvConfig } = envConfigModule;
import eventBus = require('../events/eventBus.service');
import outboxRelay = require('../events/outbox.relay');
import posthogErrors = require('../infrastructure/posthog-errors.service');
import { categorizeTransaction } from '../categorization';

const DEV_SEED_TOKEN_PREFIX = 'dev-seed-';
const CHECKING_SUBTYPE: Plaid.AccountSubtype = 'checking';
const SYNC_LOCK_PREFIX = 'sync:lock:';
const SYNC_LOCK_TTL_SECONDS = 60;
// Lua script: delete the lock only if its stored token still matches ours (safe unlock)
const RELEASE_LOCK_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

// ============================================================================
// SYNC WORKER
// Syncs accounts, balances, and transactions from Plaid API into PostgreSQL:
//   1. Acquires a per-enrollment Redis distributed lock (`sync:lock:<id>`)
//   2. Fetches Plaid accounts & incremental `/transactions/sync` outside DB tx
//   3. Commits transactions, `pending_transaction_id` removals, accounts,
//      `syncCursor`, and `outbox_events` in a single PostgreSQL ACID transaction
//   4. Nudges the transactional outbox relay to flush events to RabbitMQ
// ============================================================================

let redisLockClient: any = null;
const memoryLockStore = new Map<string, { token: string; expiresAt: number }>();

async function getLockClient() {
  if (redisLockClient) {
    return redisLockClient;
  }

  if (process.env.NODE_ENV === 'test') {
    return {
      set: async (key: string, value: string, options?: { NX?: boolean; EX?: number }) => {
        const existing = memoryLockStore.get(key);
        if (options?.NX && existing && Date.now() <= existing.expiresAt) {
          return null;
        }
        const ttl = options?.EX || SYNC_LOCK_TTL_SECONDS;
        memoryLockStore.set(key, { token: value, expiresAt: Date.now() + ttl * 1000 });
        return 'OK';
      },
      eval: async (_script: string, opts: { keys: string[]; arguments: string[] }) => {
        const key = opts.keys[0];
        const expected = opts.arguments[0];
        const existing = memoryLockStore.get(key);
        if (existing && existing.token === expected) {
          memoryLockStore.delete(key);
          return 1;
        }
        return 0;
      },
    };
  }

  const url = process.env.REDIS_URL || 'redis://localhost:6379';
  const client = createClient({ url });
  client.on('error', (err) => {
    console.error('Redis sync lock error:', err.message);
  });
  await client.connect();
  redisLockClient = client;
  return redisLockClient;
}

function setLockClient(customClient: any) {
  redisLockClient = customClient;
}

function clearMemoryLocks() {
  memoryLockStore.clear();
}

async function acquireEnrollmentLock(enrollmentId: string): Promise<string | null> {
  const lockKey = `${SYNC_LOCK_PREFIX}${enrollmentId}`;
  const lockToken = crypto.randomUUID();
  try {
    const client = await getLockClient();
    // NX = set only if not already locked; EX = auto-expire after TTL
    const result = await client.set(lockKey, lockToken, { NX: true, EX: SYNC_LOCK_TTL_SECONDS });
    return result === 'OK' || result === true ? lockToken : null;
  } catch (err) {
    // Fail open if Redis is unavailable so syncing still works
    posthogErrors.captureException(err, {
      service: 'sync.worker',
      action: 'acquireEnrollmentLock',
      enrollmentId,
    });
    return lockToken;
  }
}

async function releaseEnrollmentLock(enrollmentId: string, lockToken: string): Promise<void> {
  const lockKey = `${SYNC_LOCK_PREFIX}${enrollmentId}`;
  try {
    const client = await getLockClient();
    await client.eval(RELEASE_LOCK_LUA, {
      keys: [lockKey],
      arguments: [lockToken],
    });
  } catch {
    // Lock will expire automatically via TTL
  }
}

async function getCachedAccountsForEnrollment(enrollment, userId) {
  const cachedAccounts = await db.Account.findAll({
    where: { enrollmentId: enrollment.enrollmentId, userId },
    order: [['createdAt', 'ASC']],
  });
  return cachedAccounts.map((acct) => ({
    id: acct.accountId,
    name: acct.name,
    last_four: acct.lastFour,
    type: acct.type,
    subtype: acct.subtype,
    institution: { name: acct.institutionName || enrollment.institutionName || 'Bank' },
    balances: { current: parseFloat(acct.balance) || 0 },
  }));
}

// Helper: Fetch incremental transactions for a Plaid Item using cursor pagination
async function fetchItemTransactionsWithCursor(accessToken, initialCursor) {
  const addedOrModified = [];
  const removedIds = [];
  let cursor = initialCursor || null;
  const pageSize = 250;
  const maxPages = 4; // Up to 1,000 transactions per sync

  for (let page = 0; page < maxPages; page++) {
    const syncPage = await bankAdapter.syncTransactions(accessToken, cursor, pageSize);
    if (!syncPage) {
      break;
    }

    if (Array.isArray(syncPage.added)) {
      for (let i = 0; i < syncPage.added.length; i++) {
        addedOrModified.push(syncPage.added[i]);
      }
    }

    if (Array.isArray(syncPage.modified)) {
      for (let i = 0; i < syncPage.modified.length; i++) {
        addedOrModified.push(syncPage.modified[i]);
      }
    }

    if (Array.isArray(syncPage.removed)) {
      for (let i = 0; i < syncPage.removed.length; i++) {
        removedIds.push(syncPage.removed[i]);
      }
    }

    cursor = syncPage.nextCursor || cursor;

    if (!syncPage.hasMore) {
      break;
    }
  }

  return {
    transactions: addedOrModified,
    removedIds,
    nextCursor: cursor,
  };
}

// Sync all accounts, balances, and transactions for a single Plaid enrollment (Item)
async function syncEnrollmentData(enrollment, userId) {
  // Step 1: Decrypt the access_token from the Secrets Vault
  const accessToken = secretsVault.decryptToken(enrollment.accessToken);

  // In non-production environments, return locally seeded accounts for development seed enrollments
  // without making live Plaid API calls
  if (
    !getEnvConfig().isProduction &&
    typeof accessToken === 'string' &&
    accessToken.startsWith(DEV_SEED_TOKEN_PREFIX)
  ) {
    return await getCachedAccountsForEnrollment(enrollment, userId);
  }

  // Step 2: Acquire per-enrollment Redis distributed lock to prevent concurrent duplicate syncs
  const lockToken = await acquireEnrollmentLock(enrollment.enrollmentId);
  if (!lockToken) {
    return await getCachedAccountsForEnrollment(enrollment, userId);
  }

  try {
    // Step 3: Fetch accounts, balances, and incremental transactions from Plaid OUTSIDE DB transaction
    const plaidAccounts = await bankAdapter.getAccounts(accessToken);
    const accountList = Array.isArray(plaidAccounts) ? plaidAccounts : [];
    const defaultBankName = enrollment.institutionName || null;
    const todayStr = new Date().toISOString().slice(0, 10);

    const accountMap: Record<string, any> = {};
    for (let i = 0; i < accountList.length; i++) {
      const acct = accountList[i];
      accountMap[acct.id] = acct;
    }

    const isInitialSync = !enrollment.syncCursor;
    let latestEnrollmentCursor = enrollment.syncCursor || null;
    let incomingTransactions: any[] = [];
    const removedIdSet = new Set<string>();

    try {
      const syncResult = await fetchItemTransactionsWithCursor(accessToken, latestEnrollmentCursor);
      latestEnrollmentCursor = syncResult.nextCursor || latestEnrollmentCursor;
      incomingTransactions = syncResult.transactions;
      for (const removedId of syncResult.removedIds) {
        if (removedId) {
          removedIdSet.add(removedId);
        }
      }
    } catch {
      // Allow account/balance sync to proceed even if transaction sync fails
    }

    // Resolve any missing account balances via Plaid API before opening the DB transaction
    const resolvedAccountRows = [];
    for (let i = 0; i < accountList.length; i++) {
      const plaidAccount = accountList[i];
      let balanceValue: number | null = null;
      const rawCurrent =
        plaidAccount.balances?.current ??
        plaidAccount.balances?.ledger ??
        plaidAccount.balances?.available;

      if (rawCurrent !== undefined && rawCurrent !== null) {
        balanceValue = parseFloat(String(rawCurrent)) || 0;
      } else {
        try {
          const balances = await bankAdapter.getBalances(accessToken, plaidAccount.id);
          const rawBalance = balances?.current ?? balances?.ledger ?? balances?.available ?? 0;
          balanceValue = parseFloat(String(rawBalance)) || 0;
        } catch {
          balanceValue = null;
        }
      }

      resolvedAccountRows.push({
        plaidAccount,
        balanceValue,
        institutionName: defaultBankName || plaidAccount.institution?.name || null,
      });
    }

    // Step 4: Commit transactions, pending->posted removals, accounts, syncCursor, and outbox events
    // inside a single PostgreSQL ACID transaction
    let userRules: any[] = [];
    try {
      const userRulesRecords = await db.Rule.findAll({
        where: { userId },
        order: [['priority', 'ASC']],
      });
      userRules = Array.isArray(userRulesRecords)
        ? userRulesRecords.map((r: any) => (r.toJSON ? r.toJSON() : r))
        : [];
    } catch {
      userRules = [];
    }

    let outboxCount = 0;
    await db.sequelize.transaction(async (t) => {
      const incomingTxnIds = incomingTransactions
        .map((txn) => txn?.id)
        .filter((id): id is string => Boolean(id));
      const existingTxnIds = new Set<string>();
      const existingTxnMap = new Map<
        string,
        {
          category: string | null;
          categorySource: string | null;
          description: string | null;
          descriptionSource: string | null;
          matchedRuleId: string | null;
        }
      >();

      if (incomingTxnIds.length > 0) {
        const existingRows = await db.Transaction.findAll({
          where: { transactionId: incomingTxnIds, userId },
          attributes: [
            'transactionId',
            'category',
            'categorySource',
            'description',
            'descriptionSource',
            'matchedRuleId',
          ],
          transaction: t,
        });
        for (const row of existingRows) {
          existingTxnIds.add(row.transactionId);
          existingTxnMap.set(row.transactionId, {
            category: row.category || null,
            categorySource: row.categorySource || null,
            description: row.description || null,
            descriptionSource: row.descriptionSource || null,
            matchedRuleId: row.matchedRuleId || null,
          });
        }
      }

      const outboxRows: Array<{ eventType: string; payload: Record<string, any> }> = [];

      for (let i = 0; i < incomingTransactions.length; i++) {
        const txn = incomingTransactions[i];
        if (!txn || !txn.id) {
          continue;
        }

        // Remove superseded pending transaction row when Plaid posts a replacement transaction
        if (txn.pending_transaction_id && txn.pending_transaction_id !== txn.id) {
          removedIdSet.add(txn.pending_transaction_id);
        }

        const matchedAccount = accountMap[txn.account_id] || accountList[0] || {};
        const institutionName = defaultBankName || matchedAccount.institution?.name || null;
        const amount = parseFloat(txn.amount) || 0;
        const rawDescription = txn.raw_description || txn.description || 'Transaction';
        const plaidMerchantName = txn.plaid_merchant_name || null;
        const plaidCategory = txn.plaid_category || txn.category || null;
        const plaidDetailedCategory = txn.plaid_detailed_category || null;
        const location = txn.location || null;
        const pending = Boolean(txn.pending);
        const date = txn.date || todayStr;
        const accountId = txn.account_id || matchedAccount.id || 'unknown';
        const accountName = matchedAccount.name || 'Checking Account';
        const isCheckingAccount =
          String(matchedAccount.subtype || '').toLowerCase() === CHECKING_SUBTYPE;

        const categorized = categorizeTransaction({
          rawDescription,
          plaidMerchantName,
          plaidCategory,
          plaidDetailedCategory,
          location,
          amount,
          accountId,
          accountName,
          userRules,
        });

        const existing = existingTxnMap.get(txn.id);
        const preserveUserCategory =
          existing?.categorySource === 'user' && Boolean(existing.category);
        const preserveUserDescription =
          existing?.descriptionSource === 'user' && Boolean(existing.description);

        const resolvedCategory = preserveUserCategory ? existing!.category! : categorized.category;
        const resolvedCategorySource = preserveUserCategory ? 'user' : categorized.categorySource;
        const resolvedDescription = preserveUserDescription
          ? existing!.description!
          : categorized.description;
        const resolvedDescriptionSource = preserveUserDescription
          ? 'user'
          : categorized.descriptionSource;
        const isUserRule = userRules.some((r: any) => r.id === categorized.matchedRuleId);
        const resolvedMatchedRuleId = preserveUserCategory
          ? existing?.matchedRuleId || null
          : isUserRule
            ? categorized.matchedRuleId
            : null;

        await db.Transaction.upsert(
          {
            transactionId: txn.id,
            accountId,
            enrollmentId: enrollment.enrollmentId,
            userId,
            date,
            description: resolvedDescription,
            rawDescription,
            plaidMerchantName,
            amount,
            category: resolvedCategory,
            plaidCategory,
            plaidDetailedCategory,
            location,
            pending,
            categorySource: resolvedCategorySource,
            descriptionSource: resolvedDescriptionSource,
            accountName: matchedAccount.name || 'Account',
            institutionName,
            matchedRuleId: resolvedMatchedRuleId,
          },
          { conflictFields: ['transaction_id'], transaction: t }
        );

        // Queue brand-new positive deposits into checking accounts via the transactional outbox
        if (!isInitialSync && !existingTxnIds.has(txn.id) && isCheckingAccount && amount > 0) {
          existingTxnIds.add(txn.id);
          outboxRows.push({
            eventType: eventBus.DomainEvents.BANK_CHECKING_DEPOSIT_DETECTED,
            payload: {
              userId,
              enrollmentId: enrollment.enrollmentId,
              transactionId: txn.id,
              accountId,
              accountName,
              institutionName,
              amount,
              description: resolvedDescription,
              date,
            },
          });
        }
      }

      const allRemovedIds = Array.from(removedIdSet);
      if (allRemovedIds.length > 0) {
        await db.Transaction.destroy({
          where: {
            transactionId: allRemovedIds,
            userId,
          },
          transaction: t,
        });
      }

      for (const item of resolvedAccountRows) {
        const { plaidAccount, institutionName } = item;
        let finalBalance = item.balanceValue;
        if (finalBalance === null) {
          const existingAccount = await db.Account.findOne({
            where: { accountId: plaidAccount.id },
            transaction: t,
          });
          finalBalance = existingAccount ? parseFloat(existingAccount.balance) || 0 : 0;
        }

        await db.Account.upsert(
          {
            accountId: plaidAccount.id,
            enrollmentId: enrollment.enrollmentId,
            userId,
            name: plaidAccount.name,
            lastFour: plaidAccount.last_four,
            type: plaidAccount.type,
            subtype: plaidAccount.subtype,
            institutionName,
            balance: finalBalance,
            syncCursor: latestEnrollmentCursor,
          },
          { conflictFields: ['account_id'], transaction: t }
        );
      }

      if (latestEnrollmentCursor && latestEnrollmentCursor !== enrollment.syncCursor) {
        await enrollment.update({ syncCursor: latestEnrollmentCursor }, { transaction: t });
      }

      if (outboxRows.length > 0) {
        await db.OutboxEvent.bulkCreate(outboxRows, { transaction: t });
        outboxCount = outboxRows.length;
      }
    });

    // Nudge the outbox relay immediately after commit so notifications deliver right away
    if (outboxCount > 0) {
      outboxRelay.nudgeOutboxRelay();
    }

    return accountList;
  } finally {
    await releaseEnrollmentLock(enrollment.enrollmentId, lockToken);
  }
}

// Sync all connected enrollments for a user
async function syncAllUserEnrollments(userId) {
  const enrollments = await db.Enrollment.findAll({
    where: { userId },
  });

  const syncedEnrollments = [];
  for (let i = 0; i < enrollments.length; i++) {
    const enrollment = enrollments[i];
    const accounts = await syncEnrollmentData(enrollment, userId);
    syncedEnrollments.push({
      enrollmentId: enrollment.enrollmentId,
      institutionName: enrollment.institutionName,
      syncCursor: enrollment.syncCursor,
      accountsSynced: accounts.length,
    });
  }

  return syncedEnrollments;
}

export = {
  SYNC_LOCK_PREFIX,
  SYNC_LOCK_TTL_SECONDS,
  setLockClient,
  clearMemoryLocks,
  syncEnrollmentData,
  syncAllUserEnrollments,
};
