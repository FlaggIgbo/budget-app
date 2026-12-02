import { describe, it, afterEach } from 'node:test';
import assert = require('node:assert');
import db = require('../models');
import logger = require('../services/infrastructure/logger.service');
import posthogErrors = require('../services/infrastructure/posthog-errors.service');
import errorHandler = require('../middleware/errorHandler');
import sessionService = require('../services/authentication/session.service');

describe('Structured Logger & Session ID Correlation', () => {
  const origFindByPk = db.User.findByPk;

  afterEach(() => {
    db.User.findByPk = origFindByPk;
    sessionService.setClient(null);
    posthogErrors.setClient(null);
    posthogErrors.clearCapturedEvents();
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

  it('forwards exceptions from errorHandler to PostHog with log context', () => {
    const capturedCalls: Array<{ err: unknown; options: any }> = [];
    posthogErrors.setClient({
      captureException: (err, options) => {
        capturedCalls.push({ err, options });
      },
      shutdown: async () => {},
    });

    const resPayload: { status?: number; body?: any } = {};
    const mockRes = {
      status(code: number) {
        resPayload.status = code;
        return this;
      },
      json(body: any) {
        resPayload.body = body;
        return this;
      },
    };

    const err = Object.assign(new Error('Twilio config missing'), { statusCode: 500 });
    logger.runWithLogContext(
      { request_id: 'req_err_1', session_id: 'sess_err_1', user_id: 'usr_err_1' },
      () => {
        errorHandler(err, { originalUrl: '/api/otp/request', method: 'POST' }, mockRes, () => {});
      }
    );

    assert.strictEqual(resPayload.status, 500);
    assert.deepStrictEqual(resPayload.body, {
      success: false,
      message: 'Twilio config missing',
    });
    assert.strictEqual(capturedCalls.length, 1);
    assert.strictEqual((capturedCalls[0].err as Error).message, 'Twilio config missing');
    assert.strictEqual(capturedCalls[0].options.distinctId, 'usr_err_1');
    assert.strictEqual(capturedCalls[0].options.properties.path, '/api/otp/request');
    assert.strictEqual(capturedCalls[0].options.properties.session_id, 'sess_err_1');
    assert.strictEqual(capturedCalls[0].options.properties.request_id, 'req_err_1');
  });
});
