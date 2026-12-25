// Security middleware tests: trust proxy, OTP IP rate limiting, /metrics auth, and chat per-user rate limits
import { describe, it, before, afterEach } from 'node:test';
import assert = require('node:assert');
import request = require('./helpers/httpClient');

describe('Security Middleware (Trust Proxy, Rate Limiting & Metrics Auth)', () => {
  let app;
  let rateLimiters;
  let otpService;
  let sessionService;
  let llmService;

  const originalMetricsToken = process.env.METRICS_AUTH_TOKEN;
  let origRequestOtp;
  let origVerifySessionToken;
  let origAskFinancialAssistant;

  before(() => {
    process.env.NODE_ENV = 'test';
    app = require('../app');
    rateLimiters = require('../middleware/rateLimiters');
    otpService = require('../services/authentication/otp.service');
    sessionService = require('../services/authentication/session.service');
    llmService = require('../services/ai/llm.service');

    origRequestOtp = otpService.requestOtp;
    origVerifySessionToken = sessionService.verifySessionToken;
    origAskFinancialAssistant = llmService.askFinancialAssistant;
  });

  afterEach(async () => {
    delete process.env.ENV;
    delete process.env.env;
    delete process.env.VERCEL_ENV;
    process.env.NODE_ENV = 'test';
    if (originalMetricsToken === undefined) {
      delete process.env.METRICS_AUTH_TOKEN;
    } else {
      process.env.METRICS_AUTH_TOKEN = originalMetricsToken;
    }
    otpService.requestOtp = origRequestOtp;
    sessionService.verifySessionToken = origVerifySessionToken;
    llmService.askFinancialAssistant = origAskFinancialAssistant;
    await rateLimiters.resetRateLimiters();
  });

  describe('Trust proxy & per-IP OTP rate limit', () => {
    it('sets Express trust proxy to 1', () => {
      assert.strictEqual(app.get('trust proxy'), 1);
    });

    it('gives two different networks (X-Forwarded-For IPs) separate 10-request limits', async () => {
      const seenIps: string[] = [];
      otpService.requestOtp = async (_phone, options) => {
        seenIps.push(options?.ip || '');
        return { message: 'Code sent' };
      };

      // Network A exhausts its 10-request limit
      for (let i = 0; i < 10; i++) {
        const res = await request(app)
          .post('/api/otp/request')
          .set('X-Forwarded-For', '203.0.113.10')
          .send({ phone: `+155500000${String(i).padStart(2, '0')}` });
        assert.strictEqual(res.status, 200);
      }

      // Verify Express resolved the forwarded IP rather than loopback
      assert.strictEqual(seenIps[0], '203.0.113.10');

      // 11th request from Network A is rate-limited
      const throttledA = await request(app)
        .post('/api/otp/request')
        .set('X-Forwarded-For', '203.0.113.10')
        .send({ phone: '+15550000099' });
      assert.strictEqual(throttledA.status, 429);
      assert.ok(throttledA.headers['retry-after']);

      // Network B still has its own separate limit and succeeds
      const allowedB = await request(app)
        .post('/api/otp/request')
        .set('X-Forwarded-For', '198.51.100.20')
        .send({ phone: '+15550000099' });
      assert.strictEqual(allowedB.status, 200);
      assert.strictEqual(seenIps[seenIps.length - 1], '198.51.100.20');
    });

    it('skips OTP IP rate limiting in development/preview environments', async () => {
      process.env.ENV = 'development';
      process.env.NODE_ENV = 'production';
      otpService.requestOtp = async () => ({ message: 'Code sent' });

      for (let i = 0; i < 12; i++) {
        const res = await request(app)
          .post('/api/otp/request')
          .set('X-Forwarded-For', '203.0.113.50')
          .send({ phone: '+15551234567' });
        assert.strictEqual(res.status, 200);
      }
    });
  });

  describe('GET /metrics authorization', () => {
    it('rejects requests when METRICS_AUTH_TOKEN is unset', async () => {
      delete process.env.METRICS_AUTH_TOKEN;
      const res = await request(app).get('/metrics');
      assert.strictEqual(res.status, 401);
      assert.strictEqual(res.headers['www-authenticate'], 'Bearer');
    });

    it('rejects requests without a matching Bearer token', async () => {
      process.env.METRICS_AUTH_TOKEN = 'super-secret-metrics-token';

      const missing = await request(app).get('/metrics');
      assert.strictEqual(missing.status, 401);

      const wrong = await request(app).get('/metrics').set('Authorization', 'Bearer wrong-token');
      assert.strictEqual(wrong.status, 401);
    });

    it('returns 200 with Prometheus metrics when Bearer token matches', async () => {
      process.env.METRICS_AUTH_TOKEN = 'super-secret-metrics-token';

      const res = await request(app)
        .get('/metrics')
        .set('Authorization', 'Bearer super-secret-metrics-token');
      assert.strictEqual(res.status, 200);
      assert.ok(res.text.includes('http_requests_in_flight') || res.text.length > 0);
    });
  });

  describe('POST /api/chat/ask per-user rate limits', () => {
    function stubAuthAndChat() {
      sessionService.verifySessionToken = async (token) => {
        if (token === 'token-user-a') {
          return { user: { id: 'user-a' }, session: { sessionId: 'sess-a', ttlSeconds: 3600 } };
        }
        if (token === 'token-user-b') {
          return { user: { id: 'user-b' }, session: { sessionId: 'sess-b', ttlSeconds: 3600 } };
        }
        return { error: 'Not authenticated', status: 401 };
      };
      llmService.askFinancialAssistant = async (_userId, question) => ({
        todo: false,
        reply: `Answer for: ${question}`,
      });
    }

    it('caps each user at 5 messages per minute independently', async () => {
      stubAuthAndChat();

      // User A sends 5 messages successfully
      for (let i = 0; i < 5; i++) {
        const res = await request(app)
          .post('/api/chat/ask')
          .set('Cookie', 'session=token-user-a')
          .send({ question: `Question ${i}` });
        assert.strictEqual(res.status, 200);
      }

      // User A's 6th message within a minute is blocked
      const blockedA = await request(app)
        .post('/api/chat/ask')
        .set('Cookie', 'session=token-user-a')
        .send({ question: 'Question 6' });
      assert.strictEqual(blockedA.status, 429);
      assert.ok(blockedA.body.error?.toLowerCase().includes('minute'));
      assert.ok(blockedA.headers['retry-after']);

      // User B (same IP) is unaffected and succeeds
      const allowedB = await request(app)
        .post('/api/chat/ask')
        .set('Cookie', 'session=token-user-b')
        .send({ question: 'Hello from User B' });
      assert.strictEqual(allowedB.status, 200);
    });

    it('caps each user at 50 messages per 24 hours', async () => {
      stubAuthAndChat();

      for (let i = 0; i < 50; i++) {
        if (i > 0 && i % 5 === 0) {
          // Simulate a new minute window while keeping the 24-hour counter intact
          await rateLimiters.resetChatMinuteRateLimiter();
        }
        const res = await request(app)
          .post('/api/chat/ask')
          .set('Cookie', 'session=token-user-a')
          .send({ question: `Daily question ${i}` });
        assert.strictEqual(res.status, 200);
      }

      await rateLimiters.resetChatMinuteRateLimiter();

      // 51st message in 24 hours is blocked by the daily limiter
      const blockedDaily = await request(app)
        .post('/api/chat/ask')
        .set('Cookie', 'session=token-user-a')
        .send({ question: 'Daily question 51' });
      assert.strictEqual(blockedDaily.status, 429);
      assert.ok(blockedDaily.body.error?.toLowerCase().includes('daily'));
      assert.ok(blockedDaily.headers['retry-after']);

      // User B still has their own daily allowance
      const allowedB = await request(app)
        .post('/api/chat/ask')
        .set('Cookie', 'session=token-user-b')
        .send({ question: 'Daily question for B' });
      assert.strictEqual(allowedB.status, 200);
    });

    it('skips chat rate limiting in development/preview environments', async () => {
      process.env.ENV = 'development';
      process.env.NODE_ENV = 'development';
      stubAuthAndChat();

      for (let i = 0; i < 7; i++) {
        const res = await request(app)
          .post('/api/chat/ask')
          .set('Cookie', 'session=token-user-a')
          .send({ question: `Dev question ${i}` });
        assert.strictEqual(res.status, 200);
      }
    });
  });
});
