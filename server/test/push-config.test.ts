// Startup guard for Web Push configuration: missing VAPID keys must fail loudly
// (production startup aborts) instead of failing silently on every delivery.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert = require('node:assert');

process.env.NODE_ENV = 'test';

import pushServiceModule = require('../push_service');
const { pushService, pushConfigCheck } = pushServiceModule;
import posthogErrors = require('../services/infrastructure/posthog-errors.service');

const ENV_KEYS = [
  'ENV',
  'env',
  'VERCEL_ENV',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
  'PUSH_ALLOW_UNCONFIGURED',
];

describe('Web Push startup configuration guard', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    pushService.resetEphemeralVapidKeys();
    posthogErrors.clearCapturedEvents();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    pushService.resetEphemeralVapidKeys();
    posthogErrors.clearCapturedEvents();
  });

  it('refuses to start production without VAPID keys and reports an error-level event', () => {
    process.env.ENV = 'production';

    assert.throws(
      () => pushConfigCheck.assertPushNotificationsConfigured(),
      (err: Error & { code?: string }) => {
        assert.strictEqual(err.code, 'PUSH_NOT_CONFIGURED');
        assert.match(err.message, /VAPID_PUBLIC_KEY/);
        return true;
      }
    );

    const errors = posthogErrors
      .getCapturedEvents()
      .filter((event) => event.type === 'message' && event.level === 'error');
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0].message, /VAPID keys are not configured/);
  });

  it('starts production without push when PUSH_ALLOW_UNCONFIGURED=true, but warns', () => {
    process.env.ENV = 'production';
    process.env.PUSH_ALLOW_UNCONFIGURED = 'true';

    const status = pushConfigCheck.assertPushNotificationsConfigured();

    assert.strictEqual(status.ok, true);
    assert.strictEqual(status.configured, false);
    assert.match(String(status.reason), /VAPID_PUBLIC_KEY/);

    const warnings = posthogErrors
      .getCapturedEvents()
      .filter((event) => event.type === 'message' && event.level === 'warn');
    assert.ok(
      warnings.some((event) => /PUSH_ALLOW_UNCONFIGURED/.test(event.message)),
      'expected a warning naming the override variable'
    );
  });

  it('accepts configured production keys without warning', () => {
    const keys = pushService.generateVapidKeys();
    process.env.ENV = 'production';
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;

    const status = pushConfigCheck.assertPushNotificationsConfigured();

    assert.deepStrictEqual(
      { ok: status.ok, configured: status.configured, ephemeral: status.ephemeral },
      { ok: true, configured: true, ephemeral: false }
    );
    assert.strictEqual(posthogErrors.getCapturedEvents().length, 0);
  });

  it('warns (but allows startup) when development falls back to ephemeral keys', () => {
    const status = pushConfigCheck.assertPushNotificationsConfigured();

    assert.strictEqual(status.ok, true);
    assert.strictEqual(status.configured, true);
    assert.strictEqual(status.ephemeral, true);

    const warnings = posthogErrors
      .getCapturedEvents()
      .filter((event) => event.type === 'message' && event.level === 'warn');
    assert.ok(
      warnings.some((event) => /ephemeral VAPID keys/.test(event.message)),
      'expected an ephemeral-key warning naming the restart hazard'
    );
  });
});
