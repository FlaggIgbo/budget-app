// Budget threshold push alerts: pure threshold math, durable once-per-month ledger,
// outbox emission, timezone & pending-hold handling, production call-site integration,
// and end-to-end delivery idempotency ("one alert even if sync runs twice").
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert = require('node:assert');
import crypto = require('crypto');

process.env.NODE_ENV = 'test';

import db = require('../models');
import eventBus = require('../services/events/eventBus.service');
import bankAdapter = require('../services/banking/plaid.adapter');
import secretsVault = require('../services/banking/secrets.vault');
import bankService = require('../services/banking/bank.service');
import syncWorker = require('../services/banking/sync.worker');
import queueService = require('../services/jobs/queue.service');
import ruleBackfillWorker = require('../services/jobs/rule-backfill.worker');
import posthogErrors = require('../services/infrastructure/posthog-errors.service');
import { getMonthlyBudget } from '../services/budgets/budget.service';
import * as notificationTypes from '../services/notifications/notification.types';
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

  it('treats rollover carry-over as part of the month budget without IEEE-754 float drift', () => {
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
    // Exact 80% on 100.10 + 200.20 = 300.30 (240.24 / 300.30 = 80%)
    assert.deepStrictEqual(budgetAlerts.computeCrossedThresholds(240.24, 300.3), [
      { threshold: 80, percentUsed: 80 },
    ]);
    assert.deepStrictEqual(budgetAlerts.computeCrossedThresholds(240.23, 300.3), []);
  });
});

describe('Notification type catalog', () => {
  it('derives alertable thresholds from the rule table in ascending order', () => {
    assert.deepStrictEqual(notificationTypes.getBudgetAlertThresholds('category'), [80, 100]);
    // No global-scope rules yet, but the scope exists so adding them needs no new enum member
    assert.deepStrictEqual(notificationTypes.getBudgetAlertThresholds('global'), []);
  });

  it('maps each threshold to a readable string notification type', () => {
    assert.strictEqual(
      notificationTypes.findBudgetAlertRuleByThreshold(80)?.notificationType,
      'budget_80_percent_hit'
    );
    assert.strictEqual(
      notificationTypes.findBudgetAlertRuleByThreshold(100)?.notificationType,
      'budget_100_percent_hit'
    );
    assert.strictEqual(notificationTypes.findBudgetAlertRuleByThreshold(55), undefined);
  });
});

describe('Budget threshold alerts (durable ledger + outbox + call-site hooks)', () => {
  const suffix = `${Date.now().toString().slice(-7)}${Math.floor(Math.random() * 90 + 10)}`;
  const enrollmentId = `enr_budget_alert_${suffix}`;
  const accountId = `acc_budget_alert_${suffix}`;

  // Pinned mid-month instant prevents calendar-dependent month-overflow flakes
  const fixedNow = new Date('2026-12-15T18:00:00.000Z');
  const monthKey = '2026-12-01';
  const monthDate = '2026-12-10';
  const nextMonthKey = budgetCalculator.addMonths(monthKey, 1); // 2027-01-01
  const nextMonthNow = new Date('2027-01-15T18:00:00.000Z');

  let testUser: { id: string; destroy: () => Promise<void> };
  let suiteMockAmqp: ReturnType<typeof createMockAmqpBroker>;
  let sequence = 0;

  async function addSpend(
    category: string,
    amount: number,
    opts: { date?: string; pending?: boolean; description?: string } = {}
  ) {
    sequence += 1;
    const desc = opts.description ?? `${category} purchase ${sequence}`;
    return await db.Transaction.create({
      transactionId: `txn_budget_alert_${suffix}_${sequence}`,
      accountId,
      enrollmentId,
      userId: testUser.id,
      date: opts.date ?? monthDate,
      description: desc,
      rawDescription: desc,
      amount: -amount,
      category,
      categorySource: 'plaid',
      pending: Boolean(opts.pending),
    });
  }

  async function userThresholdOutboxEvents() {
    const rows = await db.OutboxEvent.findAll({
      where: { eventType: THRESHOLD_EVENT },
      order: [['createdAt', 'ASC']],
    });
    return rows
      .filter((row: any) => row.payload?.userId === testUser.id)
      .map((row: any) => ({ id: row.id, payload: row.payload }));
  }

  async function destroyUserThresholdOutboxEvents() {
    const matching = await userThresholdOutboxEvents();
    if (matching.length > 0) {
      await db.OutboxEvent.destroy({
        where: { id: matching.map((row) => row.id) },
      });
    }
  }

  before(async () => {
    await runMigrations(db.sequelize);
    suiteMockAmqp = createMockAmqpBroker();
    eventBus.setChannelFactory(suiteMockAmqp.channelFactory);

    testUser = await db.User.create({
      firstName: 'Budget',
      lastName: 'AlertUser',
      phone: `+1555${suffix.slice(0, 7)}`,
      email: `budget.alerts.${suffix}@example.com`,
    });

    await db.Enrollment.create({
      enrollmentId,
      accessToken: secretsVault.encryptToken('access-sandbox-budget-alerts'),
      institutionName: 'Test Bank',
      syncCursor: 'cursor_initial',
      userId: testUser.id,
    });
  });

  after(async () => {
    await eventBus.close();
    eventBus.setChannelFactory(null);
    await destroyUserThresholdOutboxEvents();
    await db.Account.destroy({ where: { userId: testUser.id } });
    await db.Transaction.destroy({ where: { userId: testUser.id } });
    if (testUser) {
      await testUser.destroy();
    }
  });

  beforeEach(async () => {
    await db.BudgetDefault.destroy({ where: { userId: testUser.id } });
    await db.BudgetMonth.destroy({ where: { userId: testUser.id } });
    await db.BudgetAlertEvent.destroy({ where: { userId: testUser.id } });
    await db.Rule.destroy({ where: { userId: testUser.id } });
    await db.Transaction.destroy({ where: { userId: testUser.id } });
    await db.User.update({ timeZone: null }, { where: { id: testUser.id } });
    await destroyUserThresholdOutboxEvents();
    syncWorker.clearMemoryLocks();
  });

  it('sends exactly one 80% alert even when evaluated repeatedly or concurrently', async () => {
    await db.BudgetDefault.create({
      userId: testUser.id,
      category: 'Groceries',
      amount: 500,
      startMonth: monthKey,
    });
    await addSpend('Groceries', 420); // 84% of $500

    // Race 3 concurrent evaluations against PostgreSQL unique index
    const results = await Promise.all([
      budgetAlerts.evaluateBudgetThresholds(testUser.id, { now: fixedNow }),
      budgetAlerts.evaluateBudgetThresholds(testUser.id, { now: fixedNow }),
      budgetAlerts.evaluateBudgetThresholds(testUser.id, { now: fixedNow }),
    ]);

    const totalEmitted = results.flatMap((r) => r.alerts);
    assert.strictEqual(totalEmitted.length, 1, 'concurrent syncs must emit exactly one alert');
    assert.strictEqual(totalEmitted[0].category, 'Groceries');
    assert.strictEqual(totalEmitted[0].threshold, 80);
    assert.strictEqual(totalEmitted[0].notificationType, 'budget_80_percent_hit');
    assert.strictEqual(totalEmitted[0].netSpent, 420);
    assert.strictEqual(totalEmitted[0].totalAvailable, 500);

    // Subsequent sequential sync evaluation in the same month
    const subsequent = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now: fixedNow });
    assert.deepStrictEqual(subsequent.alerts, [], 'repeated sync must not re-alert');

    const events = await userThresholdOutboxEvents();
    assert.strictEqual(events.length, 1, 'only one outbox event may exist');
    assert.strictEqual(
      events[0].payload.notificationType,
      'budget_80_percent_hit',
      'the outbox payload must carry the typed notification, not just a magic 80'
    );

    const ledgerRows = await db.BudgetAlertEvent.findAll({ where: { userId: testUser.id } });
    assert.strictEqual(ledgerRows.length, 1);
    assert.strictEqual(ledgerRows[0].threshold, 80);
    assert.strictEqual(ledgerRows[0].category, 'Groceries');
  });

  it('coalesces a single jump past 100% into one 100% push while claiming both 80% and 100% in the ledger', async () => {
    await db.BudgetDefault.create({
      userId: testUser.id,
      category: 'Food & Drink',
      amount: 300,
      startMonth: monthKey,
    });
    await addSpend('Food & Drink', 360); // 120%

    const result = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now: fixedNow });
    assert.deepStrictEqual(
      result.claimedThresholds.map((c) => c.threshold),
      [80, 100],
      'both 80% and 100% must be recorded in the ledger'
    );
    assert.deepStrictEqual(
      result.alerts.map((alert) => alert.threshold),
      [100],
      'only the highest newly crossed threshold (100%) should emit a push notification'
    );

    const events = await userThresholdOutboxEvents();
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].payload.category, 'Food & Drink');
    assert.strictEqual(events[0].payload.month, '2026-12');
    assert.strictEqual(events[0].payload.threshold, 100);
    assert.strictEqual(events[0].payload.notificationType, 'budget_100_percent_hit');
    assert.strictEqual(events[0].payload.netSpent, 360);
    assert.strictEqual(events[0].payload.totalAvailable, 300);
    assert.strictEqual(events[0].payload.percentUsed, 120);

    // Refunding $105 down to $255 (85%) must NOT trigger a late 80% alert because 80% was claimed
    await addSpend('Food & Drink', -105);
    const afterRefund = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now: fixedNow });
    assert.deepStrictEqual(afterRefund.alerts, []);
    assert.strictEqual((await userThresholdOutboxEvents()).length, 1);
  });

  it('emits 80% first and 100% later when spending crosses thresholds sequentially, without float drift', async () => {
    // 200.20 leftover from Nov + 100.10 Dec target = 300.30 exact available (classic IEEE-754 trap)
    await db.BudgetDefault.create({
      userId: testUser.id,
      category: 'Groceries',
      amount: 200.2,
      startMonth: '2026-11-01',
    });
    await db.BudgetMonth.create({
      userId: testUser.id,
      category: 'Groceries',
      month: monthKey,
      amount: 100.1,
      isOverride: true,
    });

    await addSpend('Groceries', 250); // 83.25% of 300.30
    const first = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now: fixedNow });
    assert.strictEqual(first.alerts.length, 1);
    assert.strictEqual(first.alerts[0].threshold, 80);
    assert.strictEqual(first.alerts[0].totalAvailable, 300.3);

    await addSpend('Groceries', 60); // 310 / 300.30 = 103.23%
    const second = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now: fixedNow });
    assert.strictEqual(second.alerts.length, 1);
    assert.strictEqual(second.alerts[0].threshold, 100);
    assert.strictEqual(second.alerts[0].totalAvailable, 300.3);

    const events = await userThresholdOutboxEvents();
    assert.deepStrictEqual(
      events.map((e) => e.payload.threshold),
      [80, 100]
    );
    assert.strictEqual(events[1].payload.totalAvailable, 300.3);
  });

  it('ignores unposted pending pre-authorization holds until they post', async () => {
    await db.BudgetDefault.create({
      userId: testUser.id,
      category: 'Travel',
      amount: 500,
      startMonth: monthKey,
    });

    // Pending $450 hotel hold (90%) must not fire a premature alert or burn the ledger row
    const pendingHold = await addSpend('Travel', 450, { pending: true });
    const whilePending = await budgetAlerts.evaluateBudgetThresholds(testUser.id, {
      now: fixedNow,
    });
    assert.deepStrictEqual(whilePending.alerts, []);
    assert.strictEqual(await db.BudgetAlertEvent.count({ where: { userId: testUser.id } }), 0);

    // Once posted at $420 (84%), the 80% alert fires normally
    await pendingHold.update({ pending: false, amount: -420 });
    const oncePosted = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now: fixedNow });
    assert.strictEqual(oncePosted.alerts.length, 1);
    assert.strictEqual(oncePosted.alerts[0].threshold, 80);
    assert.strictEqual(oncePosted.alerts[0].netSpent, 420);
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

    const result = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now: fixedNow });
    assert.deepStrictEqual(result.alerts, []);
    assert.strictEqual((await userThresholdOutboxEvents()).length, 0);
  });

  it('re-alerts in a new month once the ledger period rolls over and spend crosses 80% again', async () => {
    await db.BudgetDefault.create({
      userId: testUser.id,
      category: 'Groceries',
      amount: 500,
      startMonth: monthKey,
    });
    await addSpend('Groceries', 420); // Dec: $420 / $500 (84%), $80 rolls over into Jan

    const decResult = await budgetAlerts.evaluateBudgetThresholds(testUser.id, { now: fixedNow });
    assert.strictEqual(decResult.alerts.length, 1);
    assert.strictEqual(decResult.month, monthKey);

    // Start of January before new transactions: $0 / $580 available -> no alert
    const janEmpty = await budgetAlerts.evaluateBudgetThresholds(testUser.id, {
      now: nextMonthNow,
    });
    assert.strictEqual(janEmpty.month, nextMonthKey);
    assert.deepStrictEqual(janEmpty.alerts, []);

    // Spend $480 in January ($480 / $580 available = 82.76%) -> must emit a new 80% alert for 2027-01
    await addSpend('Groceries', 480, { date: '2027-01-12' });
    const janCrossed = await budgetAlerts.evaluateBudgetThresholds(testUser.id, {
      now: nextMonthNow,
    });
    assert.strictEqual(janCrossed.alerts.length, 1);
    assert.strictEqual(janCrossed.alerts[0].threshold, 80);
    assert.strictEqual(janCrossed.alerts[0].totalAvailable, 580);

    const events = await userThresholdOutboxEvents();
    assert.deepStrictEqual(
      events.map((e) => e.payload.month),
      ['2026-12', '2027-01']
    );
  });

  it('uses the user persisted IANA timezone so Dec 31 evening spend in Chicago does not skip to Jan 1 UTC', async () => {
    await db.BudgetDefault.create({
      userId: testUser.id,
      category: 'Groceries',
      amount: 500,
      startMonth: monthKey,
    });

    // Client fetches /api/budgets?tz=America/Chicago earlier, persisting users.time_zone
    await getMonthlyBudget(testUser.id, '2026-12', {
      timeZone: 'America/Chicago',
      now: new Date('2026-12-31T15:00:00.000Z'),
    });

    await addSpend('Groceries', 425, { date: '2026-12-31' });

    // Background webhook sync fires at 2026-12-31 19:30 CST == 2027-01-01T01:30:00Z (no explicit tz passed)
    const lateDec = await budgetAlerts.evaluateBudgetThresholds(testUser.id, {
      now: new Date('2027-01-01T01:30:00.000Z'),
    });
    assert.strictEqual(lateDec.month, '2026-12-01');
    assert.strictEqual(lateDec.alerts.length, 1);
    assert.strictEqual(lateDec.alerts[0].threshold, 80);
  });

  it('evaluates alerts on manual sync (syncUserTransactions), background queue sync, category PATCH, and rule backfills', async () => {
    const today = budgetCalculator.getCurrentDateInTimeZone('UTC', new Date());
    const liveMonthKey = today.monthKey;
    const liveDateStr = `${liveMonthKey.slice(0, 7)}-01`;

    await db.BudgetDefault.bulkCreate([
      { userId: testUser.id, category: 'Groceries', amount: 500, startMonth: liveMonthKey },
      { userId: testUser.id, category: 'Food & Drink', amount: 200, startMonth: liveMonthKey },
      { userId: testUser.id, category: 'Entertainment', amount: 100, startMonth: liveMonthKey },
    ]);

    // 1. Manual UI sync (POST /api/bank/transactions/sync -> bankService.syncUserTransactions)
    const origGetAccounts = bankAdapter.getAccounts;
    const origSyncTransactions = bankAdapter.syncTransactions;
    bankAdapter.getAccounts = async () => [
      {
        id: accountId,
        name: 'Checking',
        last_four: '1234',
        type: 'depository',
        subtype: 'checking',
        balances: { current: 2500 },
      },
    ];
    bankAdapter.syncTransactions = async (_accessToken: string, cursor?: string | null) => ({
      added:
        cursor === 'cursor_after_manual'
          ? []
          : [
              {
                id: `txn_manual_sync_${suffix}`,
                pending_transaction_id: null,
                account_id: accountId,
                amount: -415,
                date: liveDateStr,
                description: 'HEB GROCERY',
                raw_description: 'HEB GROCERY',
                plaid_category: 'FOOD_AND_DRINK',
                plaid_detailed_category: 'FOOD_AND_DRINK_GROCERIES',
                category: 'Groceries',
                pending: false,
              },
            ],
      modified: [],
      removed: [],
      nextCursor: 'cursor_after_manual',
      hasMore: false,
    });

    try {
      await bankService.syncUserTransactions(testUser.id);
      let events = await userThresholdOutboxEvents();
      assert.strictEqual(events.length, 1, 'manual syncUserTransactions must evaluate thresholds');
      assert.strictEqual(events[0].payload.category, 'Groceries');

      // Re-running via background queue sync must not emit a duplicate Groceries alert
      syncWorker.clearMemoryLocks();
      await queueService.handleSyncEvent({
        id: `evt_bg_sync_${suffix}`,
        type: eventBus.DomainEvents.BANK_SYNC_REQUESTED,
        payload: { userId: testUser.id, source: 'plaid_webhook' },
      });
      events = await userThresholdOutboxEvents();
      assert.strictEqual(events.length, 1, 'follow-up queue sync must remain idempotent');
    } finally {
      bankAdapter.getAccounts = origGetAccounts;
      bankAdapter.syncTransactions = origSyncTransactions;
    }

    // 2. Manual transaction category edit (bankService.updateTransaction)
    const editableTxn = await addSpend('Shopping', 175, {
      date: liveDateStr,
      description: 'BISTRO RECEIPT',
    });
    // Description-only edit does not change category -> 0 new alerts
    await bankService.updateTransaction(testUser.id, editableTxn.transactionId, {
      description: 'Birthday Bistro',
    });
    assert.strictEqual((await userThresholdOutboxEvents()).length, 1);

    // Re-categorizing from Shopping -> Food & Drink ($175 / $200 = 87.5%) -> emits Food & Drink 80% alert
    await bankService.updateTransaction(testUser.id, editableTxn.transactionId, {
      category: 'Food & Drink',
    });
    let eventsAfterEdit = await userThresholdOutboxEvents();
    assert.strictEqual(eventsAfterEdit.length, 2);
    assert.strictEqual(eventsAfterEdit[1].payload.category, 'Food & Drink');
    assert.strictEqual(eventsAfterEdit[1].payload.threshold, 80);

    // 3. Rule backfill (ruleBackfillWorker.applyRuleToPastTransactions)
    await addSpend('Other', 85, {
      date: liveDateStr,
      description: 'AMC THEATRES',
    });
    const rule = await db.Rule.create({
      userId: testUser.id,
      name: 'Movie theaters',
      priority: 1,
      matchType: 'ALL',
      conditions: [{ field: 'merchant', operator: 'contains', value: 'AMC THEATRES' }],
      action: { type: 'SET_CATEGORY', targetCategory: 'Entertainment' },
    });
    await ruleBackfillWorker.applyRuleToPastTransactions(testUser.id, rule.id);

    eventsAfterEdit = await userThresholdOutboxEvents();
    assert.strictEqual(eventsAfterEdit.length, 3);
    assert.strictEqual(eventsAfterEdit[2].payload.category, 'Entertainment');
    assert.strictEqual(eventsAfterEdit[2].payload.threshold, 80);
  });

  it('captures exceptions and returns null in evaluateBudgetThresholdsSafely without throwing', async () => {
    const captured: Array<{ err: unknown; context: Record<string, any> }> = [];
    const origCapture = posthogErrors.captureException;
    const origFindAll = db.BudgetDefault.findAll;

    posthogErrors.captureException = ((err: unknown, context: Record<string, any>) => {
      captured.push({ err, context });
    }) as typeof posthogErrors.captureException;
    db.BudgetDefault.findAll = async () => {
      throw new Error('simulated_db_outage');
    };

    try {
      const safeResult = await budgetAlerts.evaluateBudgetThresholdsSafely(testUser.id, {
        action: 'sync.manual',
      });
      assert.strictEqual(safeResult, null);
      assert.strictEqual(captured.length, 1);
      assert.strictEqual(captured[0].context.service, 'budget-alerts');
      assert.strictEqual(captured[0].context.action, 'sync.manual');
    } finally {
      db.BudgetDefault.findAll = origFindAll;
      posthogErrors.captureException = origCapture;
    }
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
    pushService.setFetchImpl(null);
    mockAmqp.reset();
    eventBus.setChannelFactory(null);
  });

  it('maps threshold crossings into budgets pushes with accurate percentage titles and banner-upgrading tags', () => {
    const job84 = pushQueue.mapEventToPushJob({
      id: 'evt_budget_80',
      type: THRESHOLD_EVENT,
      payload: {
        userId: 'usr_budget_1',
        category: 'Food & Drink',
        month: '2026-12',
        threshold: 80,
        percentUsed: 84.6,
        netSpent: 423,
        totalAvailable: 500,
      },
    });

    assert.ok(job84);
    assert.strictEqual(job84.notification.title, 'Food & Drink budget at 84%');
    assert.strictEqual(
      job84.notification.body,
      'Spent $423.00 of your $500.00 Food & Drink budget this month.'
    );
    assert.strictEqual(job84.notification.url, '/budgets');
    assert.strictEqual(job84.notification.tag, 'budget-alert-food-drink-2026-12');
    assert.strictEqual(job84.dedupeKey, 'budget:Food & Drink:2026-12:80');
    assert.ok(job84.dedupeTtlSeconds > 0, 'dedupe TTL should cover the rest of the month');
    assert.strictEqual(job84.urgency, 'normal');
    // The alert family travels with the job instead of being re-inferred from `threshold >= 100`
    assert.strictEqual(job84.notificationType, 'budget_80_percent_hit');
    assert.strictEqual(job84.notification.data.notificationType, 'budget_80_percent_hit');
    assert.strictEqual(job84.notification.data.scope, 'category');

    const exhausted = pushQueue.mapEventToPushJob({
      id: 'evt_budget_100',
      type: THRESHOLD_EVENT,
      payload: {
        userId: 'usr_budget_1',
        category: 'Food & Drink',
        month: '2026-12',
        threshold: 100,
        percentUsed: 120,
        netSpent: 600,
        totalAvailable: 500,
      },
    });
    assert.ok(exhausted);
    assert.strictEqual(exhausted.notification.title, "You've used your Food & Drink budget");
    assert.strictEqual(
      exhausted.notification.body,
      'Spent $600.00 of $500.00 for Food & Drink this month.'
    );
    // Shares the same notification.tag as 80% so the OS/browser replaces an unread 80% banner
    assert.strictEqual(exhausted.notification.tag, job84.notification.tag);
    // Keeps a distinct threshold-scoped Redis dedupeKey so 100% still delivers after 80%
    assert.strictEqual(exhausted.dedupeKey, 'budget:Food & Drink:2026-12:100');
    assert.strictEqual(exhausted.urgency, 'high');
    assert.strictEqual(exhausted.notificationType, 'budget_100_percent_hit');
  });

  it('selects copy from the typed notification and rejects type/threshold disagreements', () => {
    const typed = pushQueue.mapEventToPushJob({
      id: 'evt_typed_100',
      type: THRESHOLD_EVENT,
      payload: {
        userId: 'usr_budget_1',
        category: 'Groceries',
        month: '2026-12',
        notificationType: 'budget_100_percent_hit',
        threshold: 100,
        percentUsed: 101,
        netSpent: 505,
        totalAvailable: 500,
      },
    });
    assert.ok(typed);
    assert.strictEqual(typed.notification.title, "You've used your Groceries budget");
    assert.strictEqual(typed.urgency, 'high');

    // An 80% label on a 100% crossing would tell the user the wrong thing: ignore it
    assert.strictEqual(
      pushQueue.mapEventToPushJob({
        id: 'evt_type_mismatch',
        type: THRESHOLD_EVENT,
        payload: {
          userId: 'usr_budget_1',
          category: 'Groceries',
          month: '2026-12',
          notificationType: 'budget_80_percent_hit',
          threshold: 100,
          percentUsed: 101,
          netSpent: 505,
          totalAvailable: 500,
        },
      }),
      null
    );

    // Known but non-budget notifications must never render budget copy
    assert.strictEqual(
      pushQueue.mapEventToPushJob({
        id: 'evt_foreign_type',
        type: THRESHOLD_EVENT,
        payload: {
          userId: 'usr_budget_1',
          category: 'Groceries',
          month: '2026-12',
          notificationType: 'bank_sync_completed',
          threshold: 100,
        },
      }),
      null
    );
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

  it('delivers a duplicated threshold event only once, while allowing a later 100% upgrade to deliver', async () => {
    const suffix = `${Date.now().toString().slice(-7)}${Math.floor(Math.random() * 90 + 10)}`;
    const subUser = await db.User.create({
      firstName: 'Budget',
      lastName: 'AlertPush',
      phone: `+1666${suffix.slice(0, 7)}`,
      email: `budget.alert.push.${suffix}@example.com`,
    });
    const userId = subUser.id;

    const clientEcdh = crypto.createECDH('prime256v1');
    clientEcdh.generateKeys();
    const authSecret = crypto.randomBytes(16);
    await pushService.saveSubscription(userId, {
      endpoint: `https://fcm.googleapis.com/fcm/send/budget-alert-${suffix}`,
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

    const envelope80 = {
      id: `evt_budget_dupe_80_${suffix}`,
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

    const envelope100 = {
      id: `evt_budget_100_${suffix}`,
      type: THRESHOLD_EVENT,
      payload: {
        userId,
        category: 'Groceries',
        month: '2026-12',
        threshold: 100,
        percentUsed: 104,
        netSpent: 520,
        totalAvailable: 500,
      },
    };

    try {
      // Same 80% event delivered twice (e.g. outbox relay retried after a broker blip)
      await eventBus.publishEvent(envelope80.type, envelope80.payload, { id: envelope80.id });
      await eventBus.publishEvent(envelope80.type, envelope80.payload, { id: envelope80.id });

      await mockAmqp.drainAll(pushQueue.PUSH_QUEUE_NAME);
      assert.strictEqual(
        sendCount,
        1,
        'duplicate 80% threshold events must deliver one notification'
      );

      // Subsequent 100% crossing in the same month must still deliver (distinct dedupeKey)
      await eventBus.publishEvent(envelope100.type, envelope100.payload, { id: envelope100.id });
      await mockAmqp.drainAll(pushQueue.PUSH_QUEUE_NAME);
      assert.strictEqual(sendCount, 2, 'subsequent 100% threshold event must deliver');
    } finally {
      pushService.setFetchImpl(null);
      await subUser.destroy();
    }
  });
});
