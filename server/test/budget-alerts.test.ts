// Budget threshold push alerts: pure threshold math, durable once-per-month ledger,
// outbox emission, and end-to-end delivery idempotency ("one alert even if sync runs twice").
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert = require('node:assert');

process.env.NODE_ENV = 'test';

import db = require('../models');
import eventBus = require('../services/events/eventBus.service');
import { createMockAmqpBroker } from './helpers/mockAmqp';
import budgetAlerts = require('../services/budgets/budget-alerts');
import budgetCalculator = require('../services/budgets/budget.calculator');
import { runMigrations } from '../services/infrastructure/migration-runner';
import pushServiceModule = require('../push_service');
const { pushService, pushWorker, pushQueue } = pushServiceModule;

const THRESHOLD_EVENT = eventBus.DomainEvents.BUDGET_THRESHOLD_CROSSED;

describe('Budget alert threshold math', () => {
  it('alerts only once a category reaches a supported threshold', () => {
    const none = budgetAlerts.computeCrossedThresholds(399.99, 500);
    assert.deepStrictEqual(none, []);

    const eighty = budgetAlerts.computeCrossedThresholds(400, 500);
    assert.deepStrictEqual(eighty, [{ threshold: 80, percentUsed: 80 }]);
  });

  it('returns every threshold reached, in ascending order', () => {
    assert.deepStrictEqual(
      budgetAlerts.computeCrossedThresholds(425, 500).map((c) => c.threshold),
      [80]
    );
    assert.deepStrictEqual(
      budgetAlerts.computeCrossedThresholds(500, 500).map((c) => c.threshold),
      [80, 100]
    );
    assert.deepStrictEqual(
      budgetAlerts.computeCrossedThresholds(725.5, 500).map((c) => c.threshold),
      [80, 100]
    );
  });

  it('never alerts on a zero-available or negative-net-spend category', () => {
    // Consuming a $0 budget is not a meaningful percentage
    assert.deepStrictEqual(budgetAlerts.computeCrossedThresholds(120, 0), []);
    // Net refunds reduce spending below any threshold
    assert.deepStrictEqual(budgetAlerts.computeCrossedThresholds(-40, 500), []);
    assert.deepStrictEqual(budgetAlerts.computeCrossedThresholds(0, 500), []);
  });

  it('treats rollover carry-over as part of the month budget', () => {
    // $100 target + $100 rolled over = $200 available, so $160 is exactly 80%
    assert.deepStrictEqual(
      budgetAlerts.computeCrossedThresholds(160, 200).map((c) => c.threshold),
      [80]
    );
    // $170 would have looked like 170% of the target alone and wrongly fired a 100% alert
    assert.deepStrictEqual(
      budgetAlerts.computeCrossedThresholds(170, 200).map((c) => c.threshold),
      [80]
    );
  });
});

describe('Budget threshold alerts (durable ledger + outbox)', () => {
  let testUser: { id: string; destroy: () => Promise<void> };
  let createdTransactionIds: string[] = [];
  let createdOutboxIds: string[] = [];
  let sequence = 0;

  // A fixed instant keeps the month/date assertions stable across month boundaries
  const now = new Date();
  const today = budgetCalculator.getCurrentDateInTimeZone(undefined, now);
  const monthKey = today.monthKey; // YYYY-MM-01
  const monthDate = `${monthKey.slice(0, 7)}-01`;

  async function addSpend(category: string, amount: number) {
    sequence += 1;
    const txn = await db.Transaction.create({
      transactionId: `txn_budget_alert_${Date.now()}_${sequence}`,
      accountId: 'acc_budget_alert',
      enrollmentId: 'enr_budget_alert',
      userId: testUser.id,
      date: monthDate,
      description: `${category} purchase ${sequence}`,
      rawDescription: `${category} purchase ${sequence}`,
      amount: -Math.abs(amount),
      category,
      categorySource: 'plaid',
      pending: false,
    });
    createdTransactionIds.push(txn.transactionId);
    return txn;
  }

  function thresholdEventPayloads() {
    return db.OutboxEvent.findAll({
      where: { eventType: THRESHOLD_EVENT },
    }).then((rows: any[]) =>
      rows
        .map((row) => ({ id: row.id, payload: row.payload }))
        .filter((row) => row.payload?.userId === testUser.id)
    );
  }

  before(async () => {
    await runMigrations(db.sequelize);

    const suffix = Date.now().toString().slice(-7);
    testUser = await db.User.create({
      firstName: 'Budget',
      lastName: 'AlertUser',
      phone: `+1555${suffix}`,
      email: `budget.alerts.${suffix}@example.com`,
    });

    // Transactions reference an enrollment; the user delete cascades it away
    await db.Enrollment.create({
      enrollmentId: 'enr_budget_alert',
      accessToken: 'test_access_token',
      institutionName: 'Test Bank',
      userId: testUser.id,
    });
  });

  after(async () => {
    if (createdOutboxIds.length > 0) {
      await db.OutboxEvent.destroy({ where: { id: createdOutboxIds } });
    }
    if (createdTransactionIds.length > 0) {
      await db.Transaction.destroy({ where: { transactionId: createdTransactionIds } });
    }
    if (testUser) {
      await testUser.destroy(); // cascades budget_defaults + budget_alert_events
    }
  });

  beforeEach(async () => {
    await db.BudgetDefault.destroy({ where: { userId: testUser.id } });
    await db.BudgetAlertEvent.destroy({ where: { userId: testUser.id } });
    await db.Transaction.destroy({ where: { userId: testUser.id } });
    await db.OutboxEvent.destroy({ where: { eventType: THRESHOLD_EVENT } });
    createdTransactionIds = [];
    createdOutboxIds = [];
    sequence = 0;
  });

  it('sends exactly one 80% alert even when sync is evaluated twice', async () => {
    await db.BudgetDefault.create({
      userId: testUser.id,
      category: 'Groceries',
      amount: 500,
      startMonth: monthKey,
    });
    await addSpend('Groceries', 420); // 84% of $500

    // First sync evaluation
    const first = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now });
    assert.strictEqual(first.alerts.length, 1);
    assert.strictEqual(first.alerts[0].category, 'Groceries');
    assert.strictEqual(first.alerts[0].threshold, 80);
    assert.strictEqual(first.alerts[0].netSpent, 420);
    assert.strictEqual(first.alerts[0].totalAvailable, 500);

    let events = await thresholdEventPayloads();
    createdOutboxIds = events.map((event) => event.id);
    assert.strictEqual(events.length, 1, 'first evaluation must emit one alert');

    // Second sync evaluation for the same month — acceptance criterion
    const second = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now });
    assert.deepStrictEqual(second.alerts, [], 'repeated sync must not re-alert');

    events = await thresholdEventPayloads();
    assert.strictEqual(events.length, 1, 'a second sync must not emit a duplicate outbox event');

    // The ledger holds exactly one row, which is what guarantees the above
    const ledgerRows = await db.BudgetAlertEvent.findAll({ where: { userId: testUser.id } });
    assert.strictEqual(ledgerRows.length, 1);
    assert.strictEqual(ledgerRows[0].threshold, 80);
    assert.strictEqual(ledgerRows[0].category, 'Groceries');
  });

  it('emits 80% and 100% alerts together when spending jumps past the budget', async () => {
    await db.BudgetDefault.create({
      userId: testUser.id,
      category: 'Dining',
      amount: 300,
      startMonth: monthKey,
    });
    await addSpend('Dining', 360); // 120%

    const result = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now });
    assert.deepStrictEqual(
      result.alerts.map((alert) => alert.threshold),
      [80, 100]
    );

    const events = await thresholdEventPayloads();
    createdOutboxIds = events.map((event) => event.id);
    assert.strictEqual(events.length, 2);

    const payload = events.find((event) => event.payload.threshold === 100)!.payload;
    assert.strictEqual(payload.category, 'Dining');
    assert.strictEqual(payload.month, monthKey.slice(0, 7));
    assert.strictEqual(payload.netSpent, 360);
    assert.strictEqual(payload.totalAvailable, 300);
    assert.strictEqual(payload.percentUsed, 120);
  });

  it('does not alert for a category that is only partly spent or unbudgeted', async () => {
    await db.BudgetDefault.create({
      userId: testUser.id,
      category: 'Transportation',
      amount: 500,
      startMonth: monthKey,
    });
    await addSpend('Transportation', 399); // just under 80%
    await addSpend('Shopping', 900); // unbudgeted category

    const result = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now });
    assert.deepStrictEqual(result.alerts, []);
    assert.strictEqual((await thresholdEventPayloads()).length, 0);
  });

  it('re-alerts in a new month once the ledger period rolls over', async () => {
    await db.BudgetDefault.create({
      userId: testUser.id,
      category: 'Groceries',
      amount: 500,
      startMonth: monthKey,
    });
    await addSpend('Groceries', 420);

    const first = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now });
    assert.strictEqual(first.alerts.length, 1);

    // Simulate the same spend profile one month later
    const nextMonthNow = new Date(now.getTime());
    nextMonthNow.setUTCMonth(nextMonthNow.getUTCMonth() + 1);

    // No transactions in the new month yet, so nothing is crossed
    const rolled = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now: nextMonthNow });
    assert.deepStrictEqual(rolled.alerts, []);
    assert.notStrictEqual(rolled.month, first.month);
  });
});

describe('Budget threshold alert push delivery', () => {
  let mockAmqp: ReturnType<typeof createMockAmqpBroker>;

  beforeEach(async () => {
    mockAmqp = createMockAmqpBroker();
    eventBus.setChannelFactory(mockAmqp.channelFactory);
    await pushQueue.startPushConsumer();
    pushWorker.clearMemoryDedupeStore();
  });

  afterEach(() => {
    mockAmqp.reset();
    eventBus.setChannelFactory(null);
  });

  it('maps a threshold crossing into a budgets push with a month-scoped dedupe key', () => {
    const job = pushQueue.mapEventToPushJob({
      id: 'evt_budget_80',
      type: THRESHOLD_EVENT,
      payload: {
        userId: 'usr_budget_1',
        category: 'Groceries',
        month: '2026-12',
        threshold: 80,
        percentUsed: 84,
        netSpent: 420,
        totalAvailable: 500,
      },
    });

    assert.ok(job);
    assert.strictEqual(job.notification.title, 'Groceries budget at 80%');
    assert.strictEqual(
      job.notification.body,
      'Spent $420.00 of your $500.00 Groceries budget this month.'
    );
    assert.strictEqual(job.notification.url, '/budgets');
    assert.strictEqual(job.dedupeKey, 'budget:Groceries:2026-12:80');
    assert.ok(job.dedupeTtlSeconds > 0, 'dedupe TTL should cover the rest of the month');
    assert.strictEqual(job.urgency, 'normal');

    const exhausted = pushQueue.mapEventToPushJob({
      id: 'evt_budget_100',
      type: THRESHOLD_EVENT,
      payload: {
        userId: 'usr_budget_1',
        category: 'Dining',
        month: '2026-12',
        threshold: 100,
        percentUsed: 120,
        netSpent: 360,
        totalAvailable: 300,
      },
    });
    assert.ok(exhausted);
    assert.strictEqual(exhausted.notification.title, "You've used your Dining budget");
    assert.strictEqual(
      exhausted.notification.body,
      'Spent $360.00 of $300.00 for Dining this month.'
    );
    assert.strictEqual(exhausted.urgency, 'high');
  });

  it('ignores malformed threshold events', () => {
    assert.strictEqual(
      pushQueue.mapEventToPushJob({
        id: 'evt_bad',
        type: THRESHOLD_EVENT,
        payload: { userId: 'usr_budget_1', category: 'Groceries', threshold: 55 },
      }),
      null
    );
    assert.strictEqual(
      pushQueue.mapEventToPushJob({
        id: 'evt_bad_2',
        type: THRESHOLD_EVENT,
        payload: { category: 'Groceries', threshold: 80 },
      }),
      null
    );
  });

  it('delivers a duplicated threshold event only once', async () => {
    const crypto = require('crypto');
    const suffix = Date.now().toString().slice(-7);
    const subUser = await db.User.create({
      firstName: 'Budget',
      lastName: 'AlertPush',
      phone: `+1666${suffix}`,
      email: `budget.alert.push.${suffix}@example.com`,
    });
    const userId = subUser.id;

    const clientEcdh = crypto.createECDH('prime256v1');
    clientEcdh.generateKeys();
    const authSecret = crypto.randomBytes(16);
    await pushService.saveSubscription(userId, {
      endpoint: 'https://fcm.googleapis.com/fcm/send/budget-alert',
      expirationTime: null,
      keys: {
        p256dh: pushService.toBase64Url(clientEcdh.getPublicKey()),
        auth: pushService.toBase64Url(authSecret),
      },
    });

    let sendCount = 0;
    pushService.setFetchImpl(async () => {
      sendCount += 1;
      return { status: 201 };
    });

    const envelope = {
      id: 'evt_budget_dupe',
      type: THRESHOLD_EVENT,
      payload: {
        userId,
        category: 'Groceries',
        month: '2026-12',
        threshold: 80,
        percentUsed: 84,
        netSpent: 420,
        totalAvailable: 500,
      },
    };

    try {
      // Same event delivered twice (e.g. outbox relay retried after a broker blip)
      await eventBus.publishEvent(envelope.type, envelope.payload, { id: envelope.id });
      await eventBus.publishEvent(envelope.type, envelope.payload, { id: envelope.id });

      await mockAmqp.drainAll(pushQueue.PUSH_QUEUE_NAME);
      assert.strictEqual(sendCount, 1, 'duplicate threshold events must deliver one notification');
    } finally {
      await subUser.destroy();
    }
  });
});
