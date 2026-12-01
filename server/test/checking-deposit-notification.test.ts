import { describe, it, afterEach } from 'node:test';
import assert = require('node:assert');
import db = require('../models');
import bankAdapter = require('../services/banking/plaid.adapter');
import secretsVault = require('../services/banking/secrets.vault');
import syncWorker = require('../services/banking/sync.worker');
import eventBus = require('../services/events/eventBus.service');
import outboxRelay = require('../services/events/outbox.relay');
import pushServiceModule = require('../push_service');
const { pushQueue } = pushServiceModule;

describe('Checking Account Deposit Web Push Notifications & Sync Idempotency', () => {
  const origGetAccounts = bankAdapter.getAccounts;
  const origSyncTransactions = bankAdapter.syncTransactions;
  const origPublishEvent = eventBus.publishEvent;
  const origSequelizeTx = db.sequelize.transaction;
  const origTxnFindAll = db.Transaction.findAll;
  const origTxnUpsert = db.Transaction.upsert;
  const origTxnDestroy = db.Transaction.destroy;
  const origAccountFindOne = db.Account.findOne;
  const origAccountFindAll = db.Account.findAll;
  const origAccountUpsert = db.Account.upsert;
  const origOutboxBulkCreate = db.OutboxEvent.bulkCreate;
  const origOutboxFindAll = db.OutboxEvent.findAll;

  afterEach(() => {
    bankAdapter.getAccounts = origGetAccounts;
    bankAdapter.syncTransactions = origSyncTransactions;
    eventBus.publishEvent = origPublishEvent;
    db.sequelize.transaction = origSequelizeTx;
    db.Transaction.findAll = origTxnFindAll;
    db.Transaction.upsert = origTxnUpsert;
    db.Transaction.destroy = origTxnDestroy;
    db.Account.findOne = origAccountFindOne;
    db.Account.findAll = origAccountFindAll;
    db.Account.upsert = origAccountUpsert;
    db.OutboxEvent.bulkCreate = origOutboxBulkCreate;
    db.OutboxEvent.findAll = origOutboxFindAll;
    syncWorker.setLockClient(null);
    syncWorker.clearMemoryLocks();
  });

  it('maps bank.checking.deposit_detected into a high-urgency Web Push job with 24h dedupe', () => {
    const job = pushQueue.mapEventToPushJob({
      id: 'evt_1',
      type: eventBus.DomainEvents.BANK_CHECKING_DEPOSIT_DETECTED,
      payload: {
        userId: 'usr_1',
        enrollmentId: 'enr_chase',
        accountId: 'acc_chk',
        accountName: 'Total Checking',
        transactionId: 'txn_dep_1',
        amount: 1250.5,
        description: 'Acme Corp Direct Deposit',
      },
    });

    assert.ok(job);
    assert.strictEqual(job.userId, 'usr_1');
    assert.strictEqual(job.notification.title, 'Money added to Total Checking');
    assert.strictEqual(job.notification.body, '+$1,250.50 — Acme Corp Direct Deposit');
    assert.strictEqual(job.notification.url, '/dashboard');
    assert.strictEqual(job.dedupeKey, 'checking_deposit:txn_dep_1');
    assert.strictEqual(job.dedupeTtlSeconds, 24 * 60 * 60);
    assert.strictEqual(job.urgency, 'high');

    const ignored = pushQueue.mapEventToPushJob({
      id: 'evt_2',
      type: eventBus.DomainEvents.BANK_CHECKING_DEPOSIT_DETECTED,
      payload: { userId: 'usr_1', amount: 0 },
    });
    assert.strictEqual(ignored, null);
  });

  it('commits transactions, pending_transaction_id removals, accounts, cursor, and OutboxEvent atomically', async () => {
    const outboxInserted: any[] = [];
    const destroyedIds: string[] = [];
    let txCallbackCount = 0;

    db.sequelize.transaction = (async (cb: any) => {
      txCallbackCount += 1;
      return await cb({ LOCK: { UPDATE: 'UPDATE' } });
    }) as any;

    bankAdapter.getAccounts = async () => [
      {
        id: 'acc_chk',
        account_id: 'acc_chk',
        name: 'Total Checking',
        last_four: '4421',
        type: 'depository',
        subtype: 'checking',
        balances: { current: 5000 },
      },
      {
        id: 'acc_sav',
        account_id: 'acc_sav',
        name: 'Premier Savings',
        last_four: '8890',
        type: 'depository',
        subtype: 'savings',
        balances: { current: 10000 },
      },
    ];

    bankAdapter.syncTransactions = async () => ({
      added: [
        // Should write OutboxEvent: new positive deposit on checking (with pending_transaction_id cleanup)
        {
          id: 'txn_new_deposit',
          transaction_id: 'txn_new_deposit',
          pending_transaction_id: 'txn_pending_old',
          account_id: 'acc_chk',
          date: '2026-11-30',
          description: 'Payroll Deposit',
          amount: 2400.0,
          category: 'Income',
        },
        // Should NOT write OutboxEvent: already existed in DB
        {
          id: 'txn_existing_deposit',
          transaction_id: 'txn_existing_deposit',
          pending_transaction_id: null,
          account_id: 'acc_chk',
          date: '2026-11-29',
          description: 'Old Deposit',
          amount: 100.0,
          category: 'Income',
        },
        // Should NOT write OutboxEvent: negative expense on checking
        {
          id: 'txn_expense',
          transaction_id: 'txn_expense',
          pending_transaction_id: null,
          account_id: 'acc_chk',
          date: '2026-11-30',
          description: 'Coffee Shop',
          amount: -6.5,
          category: 'Food And Drink',
        },
        // Should NOT write OutboxEvent: positive deposit on savings (not checking)
        {
          id: 'txn_savings_deposit',
          transaction_id: 'txn_savings_deposit',
          pending_transaction_id: null,
          account_id: 'acc_sav',
          date: '2026-11-30',
          description: 'Savings Transfer',
          amount: 500.0,
          category: 'Transfer',
        },
      ],
      modified: [],
      removed: [],
      nextCursor: 'cursor_2',
      hasMore: false,
    });

    db.Transaction.findAll = async () => [{ transactionId: 'txn_existing_deposit' }] as any;
    db.Transaction.upsert = async () => [{}, true] as any;
    db.Transaction.destroy = async (opts: any) => {
      destroyedIds.push(...(opts?.where?.transactionId || []));
      return 1;
    };
    db.Account.findOne = async () => null;
    db.Account.upsert = async () => [{}, true] as any;
    db.OutboxEvent.bulkCreate = async (rows: any[]) => {
      outboxInserted.push(...rows);
      return rows;
    };

    const enrollment = {
      enrollmentId: 'enr_chase',
      accessToken: secretsVault.encryptToken('access-sandbox-real-token'),
      institutionName: 'Chase',
      syncCursor: 'cursor_1', // incremental sync
      update: async () => {},
    };

    await syncWorker.syncEnrollmentData(enrollment, 'usr_1');

    assert.strictEqual(txCallbackCount, 1);
    assert.deepStrictEqual(destroyedIds, ['txn_pending_old']);
    assert.strictEqual(outboxInserted.length, 1);
    assert.strictEqual(
      outboxInserted[0].eventType,
      eventBus.DomainEvents.BANK_CHECKING_DEPOSIT_DETECTED
    );
    assert.strictEqual(outboxInserted[0].payload.transactionId, 'txn_new_deposit');
    assert.strictEqual(outboxInserted[0].payload.amount, 2400);

    // Verify initial backfill sync (syncCursor === null) writes 0 deposit outbox events
    outboxInserted.length = 0;
    await syncWorker.syncEnrollmentData({ ...enrollment, syncCursor: null }, 'usr_1');
    assert.strictEqual(outboxInserted.length, 0);
  });

  it('prevents concurrent duplicate Plaid syncs via per-enrollment Redis distributed lock', async () => {
    let plaidCalls = 0;
    syncWorker.setLockClient({
      set: async () => null, // Simulate lock already held by another worker
      eval: async () => 0,
    });

    bankAdapter.getAccounts = async () => {
      plaidCalls += 1;
      return [];
    };

    db.Account.findAll = async () => [
      {
        accountId: 'acc_cached',
        name: 'Cached Checking',
        lastFour: '1111',
        type: 'depository',
        subtype: 'checking',
        institutionName: 'Chase',
        balance: '1200.00',
      },
    ];

    const enrollment = {
      enrollmentId: 'enr_locked',
      accessToken: secretsVault.encryptToken('access-sandbox-real-token'),
      institutionName: 'Chase',
      syncCursor: 'cursor_1',
    };

    const accounts = await syncWorker.syncEnrollmentData(enrollment, 'usr_1');
    assert.strictEqual(plaidCalls, 0);
    assert.strictEqual(accounts.length, 1);
    assert.strictEqual(accounts[0].id, 'acc_cached');
  });

  it('flushes unpublished OutboxEvent rows to RabbitMQ and marks publishedAt', async () => {
    const published: any[] = [];
    const updates: any[] = [];

    db.sequelize.transaction = (async (cb: any) => cb({ LOCK: { UPDATE: 'UPDATE' } })) as any;
    db.OutboxEvent.findAll = async () => [
      {
        id: 'outbox_1',
        eventType: eventBus.DomainEvents.BANK_CHECKING_DEPOSIT_DETECTED,
        payload: { userId: 'usr_1', transactionId: 'txn_1', amount: 500 },
        priority: null,
        attempts: 0,
        update: async (patch: any) => {
          updates.push(patch);
        },
      },
    ];
    eventBus.publishEvent = async (type, payload, opts) => {
      published.push({ type, payload, opts });
      return { id: opts?.id || 'evt_1', type, occurredAt: new Date().toISOString(), payload };
    };

    const result = await outboxRelay.flushOutboxBatch();
    assert.strictEqual(result.published, 1);
    assert.strictEqual(result.failed, 0);
    assert.strictEqual(published.length, 1);
    assert.strictEqual(published[0].type, eventBus.DomainEvents.BANK_CHECKING_DEPOSIT_DETECTED);
    assert.ok(updates[0].publishedAt instanceof Date);
    assert.strictEqual(updates[0].attempts, 1);
  });
});
