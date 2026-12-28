// Delivery health for stored devices: a permanent 4xx (notably 403 after a VAPID key
// rotation) used to leave the row looking perfectly healthy. It is now recorded, surfaced
// through GET /api/push/subscriptions, and only pruned after repeated failures.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert = require('node:assert');
import crypto = require('crypto');

process.env.NODE_ENV = 'test';

import db = require('../models');
import pushServiceModule = require('../push_service');
const { pushService } = pushServiceModule;

function createSubscriptionRow(overrides: Record<string, any> = {}) {
  const browserEcdh = crypto.createECDH('prime256v1');
  browserEcdh.generateKeys();

  const row: Record<string, any> = {
    id: 'sub_health_1',
    userId: 'user_health_1',
    endpoint: 'https://fcm.googleapis.com/fcm/send/health_sub_1',
    p256dh: pushService.toBase64Url(browserEcdh.getPublicKey()),
    auth: pushService.toBase64Url(crypto.randomBytes(16)),
    expirationTime: null,
    userAgent: 'node-test',
    lastUsedAt: null,
    failureCount: 0,
    lastError: null,
    lastErrorAt: null,
    createdAt: new Date(),
    update: async (patch: Record<string, any>) => {
      Object.assign(row, patch);
      return row;
    },
    ...overrides,
  };
  return row;
}

const notification = {
  title: 'Groceries budget at 80%',
  body: 'Spent $360 of $450',
  url: '/budgets',
};

describe('Push subscription delivery health', () => {
  let destroyedEndpoints: string[];
  let updatedRows: Array<{ id: string; patch: Record<string, any> }>;

  beforeEach(() => {
    destroyedEndpoints = [];
    updatedRows = [];
    pushService.setDnsLookupImpl(async () => [{ address: '142.250.72.14' }]);

    db.PushSubscription.destroy = async ({ where }: { where: { endpoint: string } }) => {
      destroyedEndpoints.push(where.endpoint);
      return 1;
    };
    db.PushSubscription.update = async (patch: Record<string, any>, options: any) => {
      updatedRows.push({ id: options?.where?.id, patch });
      return [1];
    };
  });

  afterEach(() => {
    pushService.setFetchImpl(null);
    pushService.setDnsLookupImpl(null);
  });

  it('records a 403 as a visible failure without deleting the device', async () => {
    const row = createSubscriptionRow();
    pushService.setFetchImpl(async () => ({ status: 403 }));

    const result = await pushService.sendToSubscription(row, notification);

    assert.strictEqual(result.status, 'failed');
    assert.strictEqual(result.statusCode, 403);
    assert.match(result.error, /HTTP 403/);
    assert.match(result.error, new RegExp(`1/${pushService.PUSH_MAX_PERMANENT_FAILURES}`));

    assert.strictEqual(row.failureCount, 1);
    assert.match(row.lastError, /HTTP 403/);
    assert.ok(row.lastErrorAt instanceof Date);
    assert.deepStrictEqual(destroyedEndpoints, [], 'a single 403 must not unsubscribe the device');
  });

  it('increments the failure count on each permanent failure', async () => {
    const row = createSubscriptionRow();
    pushService.setFetchImpl(async () => ({ status: 400 }));

    await pushService.sendToSubscription(row, notification);
    await pushService.sendToSubscription(row, notification);

    assert.strictEqual(row.failureCount, 2);
    assert.deepStrictEqual(destroyedEndpoints, []);
  });

  it('prunes the device only after repeated permanent failures', async () => {
    const row = createSubscriptionRow();
    pushService.setFetchImpl(async () => ({ status: 403 }));

    await pushService.sendToSubscription(row, notification);
    await pushService.sendToSubscription(row, notification);
    const third = await pushService.sendToSubscription(row, notification);

    assert.strictEqual(third.status, 'pruned');
    assert.deepStrictEqual(destroyedEndpoints, [row.endpoint]);
  });

  it('clears the failure history after a successful delivery', async () => {
    const row = createSubscriptionRow({ failureCount: 2, lastError: 'HTTP 403: nope' });
    pushService.setFetchImpl(async () => ({ status: 201 }));

    const result = await pushService.sendToSubscription(row, notification);

    assert.strictEqual(result.status, 'delivered');
    assert.strictEqual(row.failureCount, 0);
    assert.strictEqual(row.lastError, null);
    assert.strictEqual(row.lastErrorAt, null);
    assert.ok(row.lastUsedAt instanceof Date);
  });

  it('does not record failures for transient 5xx responses', async () => {
    const row = createSubscriptionRow();
    pushService.setFetchImpl(async () => ({ status: 503 }));

    const result = await pushService.sendToSubscription(row, notification);

    assert.strictEqual(result.status, 'retryable');
    assert.strictEqual(row.failureCount, 0);
    assert.strictEqual(row.lastError, null);
    assert.deepStrictEqual(destroyedEndpoints, []);
  });

  it('exposes delivery health on the public subscription shape without leaking secrets', () => {
    const row = createSubscriptionRow({
      failureCount: 2,
      lastError: 'HTTP 403: Push service rejected request (403)',
      lastErrorAt: new Date('2026-12-27T12:00:00.000Z'),
    });

    const published = db.PushSubscription.toPublicSubscription(row);

    assert.strictEqual(published.failureCount, 2);
    assert.strictEqual(published.lastError, 'HTTP 403: Push service rejected request (403)');
    assert.strictEqual(published.lastErrorAt.toISOString(), '2026-12-27T12:00:00.000Z');
    assert.strictEqual('p256dh' in published, false);
    assert.strictEqual('auth' in published, false);
  });

  it('defaults missing health fields to a clean device', () => {
    const published = db.PushSubscription.toPublicSubscription({
      id: 'sub_minimal',
      endpoint: 'https://fcm.googleapis.com/fcm/send/minimal',
    });

    assert.strictEqual(published.failureCount, 0);
    assert.strictEqual(published.lastError, null);
    assert.strictEqual(published.lastErrorAt, null);
  });
});
