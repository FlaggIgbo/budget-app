// Startup guard, keypair validation, telemetry flush, and /api/config tests for Web Push.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert = require('node:assert');
import http = require('node:http');

process.env.NODE_ENV = 'test';

import pushServiceModule = require('../push_service');
const { pushService, pushConfigCheck } = pushServiceModule;
import posthogErrors = require('../services/infrastructure/posthog-errors.service');
import serverIndex = require('../index');
import app = require('../app');

const ENV_KEYS = [
  'ENV',
  'env',
  'VERCEL_ENV',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
  'VAPID_SUBJECT',
  'PUSH_ALLOW_UNCONFIGURED',
];

function resetEnv(savedEnv: Record<string, string | undefined>) {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
}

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
    resetEnv(savedEnv);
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
    assert.match(errors[0].message, /VAPID_PUBLIC_KEY/);
  });

  it('refuses to start production when only one VAPID key is set', () => {
    const keys = pushService.generateVapidKeys();
    process.env.ENV = 'production';
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    // VAPID_PRIVATE_KEY intentionally missing

    assert.throws(
      () => pushConfigCheck.assertPushNotificationsConfigured(),
      (err: Error & { code?: string }) => err.code === 'PUSH_NOT_CONFIGURED'
    );
  });

  it('refuses to start production when PUSH_ALLOW_UNCONFIGURED is explicitly false', () => {
    process.env.ENV = 'production';
    process.env.PUSH_ALLOW_UNCONFIGURED = 'false';

    assert.throws(
      () => pushConfigCheck.assertPushNotificationsConfigured(),
      (err: Error & { code?: string }) => err.code === 'PUSH_NOT_CONFIGURED'
    );
  });

  it('starts production without push when PUSH_ALLOW_UNCONFIGURED=true, emitting only a warning (no error)', () => {
    process.env.ENV = 'production';
    process.env.PUSH_ALLOW_UNCONFIGURED = 'true';

    const status = pushConfigCheck.assertPushNotificationsConfigured();

    assert.strictEqual(status.ok, true);
    assert.strictEqual(status.configured, false);
    assert.match(String(status.reason), /VAPID_PUBLIC_KEY/);

    const events = posthogErrors.getCapturedEvents();
    const errors = events.filter((event) => event.type === 'message' && event.level === 'error');
    const warnings = events.filter((event) => event.type === 'message' && event.level === 'warn');

    assert.strictEqual(
      errors.length,
      0,
      'intentional opt-out should not emit an error-level alert'
    );
    assert.ok(
      warnings.some((event) => /PUSH_ALLOW_UNCONFIGURED/.test(event.message)),
      'expected a warning naming the override variable'
    );
  });

  it('accepts valid, matching production keys without warning', () => {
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

  it('refuses to start production when VAPID public and private keys do not match', () => {
    const pairA = pushService.generateVapidKeys();
    const pairB = pushService.generateVapidKeys();
    process.env.ENV = 'production';
    process.env.VAPID_PUBLIC_KEY = pairA.publicKey;
    process.env.VAPID_PRIVATE_KEY = pairB.privateKey;

    assert.throws(
      () => pushConfigCheck.assertPushNotificationsConfigured(),
      (err: Error & { code?: string }) => {
        assert.strictEqual(err.code, 'PUSH_NOT_CONFIGURED');
        assert.match(err.message, /invalid/i);
        return true;
      }
    );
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

describe('pushService.validateVapidKeypair', () => {
  it('accepts a freshly generated keypair and valid mailto/https subjects', () => {
    const keys = pushService.generateVapidKeys();

    assert.deepStrictEqual(
      pushService.validateVapidKeypair(keys.publicKey, keys.privateKey, 'mailto:ops@example.com'),
      { valid: true, reason: null }
    );
    assert.deepStrictEqual(
      pushService.validateVapidKeypair(keys.publicKey, keys.privateKey, 'https://budget.example'),
      { valid: true, reason: null }
    );
  });

  it('rejects malformed base64url strings without throwing', () => {
    const res = pushService.validateVapidKeypair('not!valid!base64', 'also!invalid');
    assert.strictEqual(res.valid, false);
    assert.ok(res.reason);
  });

  it('rejects swapped public and private keys', () => {
    const keys = pushService.generateVapidKeys();
    const res = pushService.validateVapidKeypair(keys.privateKey, keys.publicKey);
    assert.strictEqual(res.valid, false);
    assert.ok(res.reason);
  });

  it('rejects valid-length keys that belong to different keypairs', () => {
    const pairA = pushService.generateVapidKeys();
    const pairB = pushService.generateVapidKeys();
    const res = pushService.validateVapidKeypair(pairA.publicKey, pairB.privateKey);
    assert.strictEqual(res.valid, false);
    assert.match(String(res.reason), /match/i);
  });

  it('rejects an invalid VAPID_SUBJECT scheme', () => {
    const keys = pushService.generateVapidKeys();
    const res = pushService.validateVapidKeypair(
      keys.publicKey,
      keys.privateKey,
      'http://insecure.example'
    );
    assert.strictEqual(res.valid, false);
    assert.match(String(res.reason), /subject/i);
  });
});

describe('flushTelemetryWithTimeout', () => {
  it('waits for all fast flush functions to finish', async () => {
    const finished: string[] = [];
    await serverIndex.flushTelemetryWithTimeout(
      [
        async () => {
          finished.push('errors');
        },
        async () => {
          finished.push('logs');
        },
      ],
      500
    );

    assert.deepStrictEqual(finished.sort(), ['errors', 'logs']);
  });

  it('still flushes other sinks when one sink rejects', async () => {
    let logsFlushed = false;
    await serverIndex.flushTelemetryWithTimeout(
      [
        async () => {
          throw new Error('sink failed');
        },
        async () => {
          logsFlushed = true;
        },
      ],
      500
    );

    assert.strictEqual(logsFlushed, true);
  });

  it('resolves within timeoutMs when a sink hangs', async () => {
    const start = Date.now();
    await serverIndex.flushTelemetryWithTimeout(
      [
        () => new Promise(() => {}), // hangs forever
      ],
      80
    );
    const elapsedMs = Date.now() - start;

    assert.ok(elapsedMs < 400, `expected flush to give up near 80ms, took ${elapsedMs}ms`);
  });
});

describe('GET /api/config push fields', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    pushService.resetEphemeralVapidKeys();
  });

  afterEach(() => {
    resetEnv(savedEnv);
    pushService.resetEphemeralVapidKeys();
  });

  it('reports pushConfigured=false and pushConfigError in production without keys', async () => {
    process.env.ENV = 'production';

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address() as { port: number };

    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/api/config`);
      assert.strictEqual(res.status, 200);
      const body = (await res.json()) as Record<string, unknown>;
      assert.strictEqual(body.pushConfigured, false);
      assert.strictEqual(body.pushEphemeral, false);
      assert.strictEqual(typeof body.pushConfigError, 'string');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
