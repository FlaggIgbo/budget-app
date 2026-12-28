// A push job for a user with no subscribed devices is dropped by design, but it must be
// observable: otherwise a budget alert is "sent" in the ledger while nobody is reachable.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert = require('node:assert');
import crypto = require('crypto');

process.env.NODE_ENV = 'test';

import db = require('../models');
import eventBus = require('../services/events/eventBus.service');
import pushServiceModule = require('../push_service');
const { pushService, pushWorker, pushQueue } = pushServiceModule;
import posthogErrors = require('../services/infrastructure/posthog-errors.service');

const fakeChannel = {
  assertQueue: async () => undefined,
  sendToQueue: () => true,
};

function budgetAlertEnvelope(overrides: Record<string, any> = {}) {
  return {
    id: 'evt_budget_1',
    type: eventBus.DomainEvents.PUSH_NOTIFICATION_REQUESTED,
    occurredAt: new Date().toISOString(),
    payload: {
      userId: 'user_unreachable_1',
      source: 'budget:threshold',
      notification: {
        title: 'Groceries budget at 80%',
        body: 'Spent $360.00 of your $450.00 Groceries budget this month.',
        url: '/budgets',
      },
      ...overrides,
    },
  };
}

function unreachableWarnings() {
  return posthogErrors
    .getCapturedEvents()
    .filter(
      (event) =>
        event.type === 'message' &&
        event.level === 'warn' &&
        /no subscribed devices/i.test(event.message)
    );
}

describe('Unreachable push recipients are tracked', () => {
  beforeEach(() => {
    pushWorker.clearMemoryDedupeStore();
    pushWorker.setClient(null);
    pushService.setFetchImpl(null);
    posthogErrors.clearCapturedEvents();
  });

  afterEach(() => {
    pushWorker.clearMemoryDedupeStore();
    pushWorker.setClient(null);
    pushService.setFetchImpl(null);
    posthogErrors.clearCapturedEvents();
  });

  it('captures a warning when a budget alert has no devices to deliver to', async () => {
    db.PushSubscription.findAll = async () => [];

    const result = await pushQueue.handlePushEvent(budgetAlertEnvelope(), fakeChannel);

    assert.strictEqual(result.status, 'no_subscriptions');

    const warnings = unreachableWarnings();
    assert.strictEqual(warnings.length, 1);
    assert.strictEqual(warnings[0].context.userId, 'user_unreachable_1');
    assert.strictEqual(warnings[0].context.source, 'budget:threshold');
    assert.strictEqual(warnings[0].context.eventId, 'evt_budget_1');
    assert.strictEqual(warnings[0].context.pushStatus, 'no_subscriptions');
  });

  it('does not capture the warning when a device was actually delivered to', async () => {
    const browserEcdh = crypto.createECDH('prime256v1');
    browserEcdh.generateKeys();

    db.PushSubscription.findAll = async () => [
      {
        id: 'sub_1',
        endpoint: 'https://fcm.googleapis.com/fcm/send/tracked_sub_1',
        p256dh: pushService.toBase64Url(browserEcdh.getPublicKey()),
        auth: pushService.toBase64Url(crypto.randomBytes(16)),
        update: async () => undefined,
      },
    ];
    pushService.setFetchImpl(async () => ({ status: 201 }));
    // Skip the SSRF DNS lookup (the endpoint above is a synthetic path)
    pushService.setDnsLookupImpl(async () => [{ address: '142.250.72.14' }]);

    const result = await pushQueue.handlePushEvent(budgetAlertEnvelope(), fakeChannel);

    assert.strictEqual(result.status, 'completed');
    assert.strictEqual(result.deliveredCount, 1);
    assert.strictEqual(unreachableWarnings().length, 0);
  });

  it('ignores malformed events without emitting an unreachable-recipient warning', async () => {
    const result = await pushQueue.handlePushEvent(
      { id: 'evt_bad', type: eventBus.DomainEvents.PUSH_NOTIFICATION_REQUESTED, payload: {} },
      fakeChannel
    );

    assert.strictEqual(result.status, 'ignored');
    assert.strictEqual(unreachableWarnings().length, 0);
  });
});
