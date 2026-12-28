// Development VAPID keys must survive restarts: rotating them invalidates every stored
// browser PushSubscription (403 from the push service), which looks like "push broke".
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert = require('node:assert');
import fs = require('fs');
import os = require('os');
import path = require('path');

process.env.NODE_ENV = 'test';

import pushServiceModule = require('../push_service');
const { pushService } = pushServiceModule;
import devVapidKeys = require('../push_service/dev-vapid-keys');

describe('Development VAPID key persistence', () => {
  let tempDir: string;
  let envFile: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vapid-dev-'));
    envFile = path.join(tempDir, '.env.local');
    pushService.resetEphemeralVapidKeys();
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    pushService.resetEphemeralVapidKeys();
    delete process.env.VAPID_DEV_ENV_FILE;
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
  });

  it('generates, persists, and then reuses the same pair', () => {
    const first = devVapidKeys.loadOrCreateDevVapidKeys({
      generate: pushService.generateVapidKeys,
      filePath: envFile,
      environment: 'development',
    });

    assert.strictEqual(first.source, 'generated');
    assert.strictEqual(first.persisted, true);
    assert.ok(fs.existsSync(envFile));

    // A second call must read the file rather than generating, so a restart keeps the keys
    const second = devVapidKeys.loadOrCreateDevVapidKeys({
      generate: () => {
        throw new Error('should not generate when a persisted pair exists');
      },
      filePath: envFile,
      environment: 'development',
    });

    assert.strictEqual(second.source, 'file');
    assert.deepStrictEqual(second.keys, first.keys);
  });

  it('preserves unrelated lines and file permissions when writing', () => {
    fs.writeFileSync(envFile, 'RABBITMQ_URL=amqp://localhost\nSOME_FLAG=1\n', 'utf8');

    const result = devVapidKeys.loadOrCreateDevVapidKeys({
      generate: pushService.generateVapidKeys,
      filePath: envFile,
      environment: 'development',
    });

    const contents = fs.readFileSync(envFile, 'utf8');
    assert.ok(contents.includes('RABBITMQ_URL=amqp://localhost'));
    assert.ok(contents.includes(`VAPID_PUBLIC_KEY=${result.keys.publicKey}`));
    assert.ok(contents.includes(`VAPID_PRIVATE_KEY=${result.keys.privateKey}`));

    const mode = fs.statSync(envFile).mode & 0o777;
    assert.strictEqual(mode, 0o600, 'VAPID private key file must not be world-readable');
  });

  it('replaces existing VAPID assignments instead of duplicating them', () => {
    const stale = pushService.generateVapidKeys();
    fs.writeFileSync(
      envFile,
      `VAPID_PUBLIC_KEY=${stale.publicKey}\nVAPID_PRIVATE_KEY=${stale.privateKey}\nOTHER=kept\n`,
      'utf8'
    );

    const result = devVapidKeys.loadOrCreateDevVapidKeys({
      generate: pushService.generateVapidKeys,
      filePath: envFile,
      environment: 'development',
    });

    // The stale pair is valid, so it is loaded as-is (no rewrite, no duplication)
    assert.strictEqual(result.source, 'file');
    const contents = fs.readFileSync(envFile, 'utf8');
    assert.strictEqual(contents.match(/VAPID_PUBLIC_KEY=/g)?.length, 1);
    assert.ok(contents.includes('OTHER=kept'));
  });

  it('regenerates over a corrupt or half-written pair', () => {
    fs.writeFileSync(envFile, 'VAPID_PUBLIC_KEY=not-a-key\nVAPID_PRIVATE_KEY=\n', 'utf8');

    const result = devVapidKeys.loadOrCreateDevVapidKeys({
      generate: pushService.generateVapidKeys,
      filePath: envFile,
      environment: 'development',
    });

    assert.strictEqual(result.source, 'generated');
    assert.strictEqual(devVapidKeys.isValidVapidPair(result.keys), true);

    const reloaded = devVapidKeys.readKeysFromEnvFile(envFile);
    assert.deepStrictEqual(reloaded, result.keys);
  });

  it('rejects malformed key material', () => {
    assert.strictEqual(devVapidKeys.isValidVapidPair(null), false);
    assert.strictEqual(
      devVapidKeys.isValidVapidPair({ publicKey: 'abc', privateKey: 'def' }),
      false
    );
    // Compressed point (33 bytes) is not a valid VAPID public key
    assert.strictEqual(
      devVapidKeys.isValidVapidPair({
        publicKey: pushService.toBase64Url(Buffer.alloc(33, 2)),
        privateKey: pushService.toBase64Url(Buffer.alloc(32, 1)),
      }),
      false
    );
  });

  it('never touches disk in the test suite', () => {
    const result = devVapidKeys.loadOrCreateDevVapidKeys({
      generate: pushService.generateVapidKeys,
      filePath: envFile,
      environment: 'test',
    });

    assert.strictEqual(result.source, 'generated');
    assert.strictEqual(result.persisted, false);
    assert.strictEqual(result.filePath, null);
    assert.strictEqual(fs.existsSync(envFile), false);
  });

  it('keeps the same keys across getVapidConfig() calls and reports them as not ephemeral', () => {
    process.env.NODE_ENV = 'development';
    process.env.VAPID_DEV_ENV_FILE = envFile;

    try {
      const first = pushService.getVapidConfig();
      // Freshly generated keys are written to the env file, so they already survive restarts
      assert.strictEqual(first.ephemeral, false, 'generated keys are persisted immediately');
      assert.ok(fs.existsSync(envFile), 'expected the keypair to be written to the env file');

      // Simulate a restart: nothing cached, keys must come back from the env file
      pushService.resetEphemeralVapidKeys();
      const afterRestart = pushService.getVapidConfig();

      assert.strictEqual(afterRestart.configured, true);
      assert.strictEqual(afterRestart.publicKey, first.publicKey);
      assert.strictEqual(afterRestart.ephemeral, false, 'persisted keys do not rotate');
    } finally {
      process.env.NODE_ENV = 'test';
    }
  });
});
