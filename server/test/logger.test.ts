import { describe, it, afterEach } from 'node:test';
import assert = require('node:assert');
import db = require('../models');
import logger = require('../services/infrastructure/logger.service');
import sessionService = require('../services/authentication/session.service');

describe('Structured Logger & Session ID Correlation (Better Stack)', () => {
  const originalHost = process.env.BETTERSTACK_INGESTING_HOST;
  const origFindByPk = db.User.findByPk;

  afterEach(() => {
    if (originalHost === undefined) {
      delete process.env.BETTERSTACK_INGESTING_HOST;
    } else {
      process.env.BETTERSTACK_INGESTING_HOST = originalHost;
    }
    db.User.findByPk = origFindByPk;
    sessionService.setClient(null);
  });

  it('propagates request_id, session_id, and user_id via AsyncLocalStorage', () => {
    const entry = logger.runWithLogContext(
      { request_id: 'req_test_123', session_id: null, user_id: null },
      () => {
        logger.updateLogContext({ session_id: 'sess_abc_999', user_id: 'usr_42' });
        return logger.buildLogEntry('info', 'bank_sync_started', { enrollment_id: 'enr_1' });
      }
    );

    assert.strictEqual(entry.service, 'budget-app-api');
    assert.strictEqual(entry.level, 'info');
    assert.strictEqual(entry.message, 'bank_sync_started');
    assert.strictEqual(entry.request_id, 'req_test_123');
    assert.strictEqual(entry.session_id, 'sess_abc_999');
    assert.strictEqual(entry.user_id, 'usr_42');
    assert.strictEqual(entry.enrollment_id, 'enr_1');
  });

  it('generates opaque non-secret session_ids prefixed with sess_', () => {
    const sessionId1 = sessionService.generateSessionId();
    const sessionId2 = sessionService.generateSessionId();

    assert.ok(sessionId1.startsWith('sess_'));
    assert.notStrictEqual(sessionId1, sessionId2);
  });

  it('normalizes BETTERSTACK_INGESTING_HOST into an HTTPS ingestion URL', () => {
    delete process.env.BETTERSTACK_INGESTING_HOST;
    assert.strictEqual(logger.getBetterStackEndpoint(), 'https://in.logs.betterstack.com');

    process.env.BETTERSTACK_INGESTING_HOST = 'https://s12345.eu-nbg-2.betterstackdata.com/';
    assert.strictEqual(
      logger.getBetterStackEndpoint(),
      'https://s12345.eu-nbg-2.betterstackdata.com'
    );
  });

  it('refreshes Redis session TTL on verifySessionToken (sliding inactivity window)', async () => {
    const expireCalls: Array<{ key: string; ttl: number }> = [];
    sessionService.setClient({
      get: async () => JSON.stringify({ userId: 'usr_1', sessionId: 'sess_active_1' }),
      expire: async (key: string, ttl: number) => {
        expireCalls.push({ key, ttl });
        return 1;
      },
      del: async () => {},
    });
    db.User.findByPk = async () => ({ id: 'usr_1', firstName: 'Alex' });

    const result = await sessionService.verifySessionToken('tok_abc');
    assert.ok(!result.error);
    assert.strictEqual(result.session.sessionId, 'sess_active_1');
    assert.strictEqual(result.session.ttlSeconds, sessionService.getSessionTtlSeconds());
    assert.strictEqual(expireCalls.length, 1);
    assert.strictEqual(expireCalls[0].key, sessionService.getSessionKey('tok_abc'));
    assert.strictEqual(expireCalls[0].ttl, sessionService.getSessionTtlSeconds());
  });
});
