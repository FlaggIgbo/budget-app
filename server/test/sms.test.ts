import { describe, it, beforeEach, afterEach } from 'node:test';
import assert = require('node:assert');
import smsService = require('../services/communications/sms.service');
import emailService = require('../services/communications/email.service');
import otpService = require('../services/authentication/otp.service');

describe('SMS Service (Twilio Verify v2 REST API)', () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    smsService.setSmsSender(null);
    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_VERIFY_SERVICE_SID;
  });

  afterEach(() => {
    smsService.setSmsSender(null);
    emailService.setTransporter(null);
    otpService.setClient(null);
    global.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  it('throws when TWILIO_VERIFY_SERVICE_SID is missing', async () => {
    process.env.TWILIO_ACCOUNT_SID = 'AC123';
    process.env.TWILIO_AUTH_TOKEN = 'secret';

    await assert.rejects(
      () => smsService.sendVerificationSms('+15551234567'),
      /TWILIO_VERIFY_SERVICE_SID required/
    );
  });

  it('throws when TWILIO_ACCOUNT_SID or TWILIO_AUTH_TOKEN is missing', async () => {
    process.env.TWILIO_VERIFY_SERVICE_SID = 'VA123';

    await assert.rejects(
      () => smsService.sendVerificationSms('+15551234567'),
      /TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN required/
    );
  });

  it('starts an SMS verification via Twilio Verify /Verifications with Basic Auth', async () => {
    process.env.TWILIO_ACCOUNT_SID = 'AC_TEST_SID';
    process.env.TWILIO_AUTH_TOKEN = 'test_auth_token';
    process.env.TWILIO_VERIFY_SERVICE_SID = 'VA_TEST_SERVICE';

    let capturedUrl = '';
    let capturedInit: any = null;

    global.fetch = (async (url: string, init: any) => {
      capturedUrl = url;
      capturedInit = init;
      return new Response(
        JSON.stringify({
          sid: 'VE999999',
          status: 'pending',
          to: '+15551234567',
          channel: 'sms',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const result = await smsService.sendVerificationSms('+15551234567');

    assert.strictEqual(
      capturedUrl,
      'https://verify.twilio.com/v2/Services/VA_TEST_SERVICE/Verifications'
    );
    assert.strictEqual(capturedInit.method, 'POST');
    assert.strictEqual(
      capturedInit.headers.Authorization,
      `Basic ${Buffer.from('AC_TEST_SID:test_auth_token').toString('base64')}`
    );
    assert.strictEqual(capturedInit.headers['Content-Type'], 'application/x-www-form-urlencoded');

    const bodyParams = new URLSearchParams(capturedInit.body.toString());
    assert.strictEqual(bodyParams.get('To'), '+15551234567');
    assert.strictEqual(bodyParams.get('Channel'), 'sms');
    assert.strictEqual(result.sid, 'VE999999');
  });

  it('throws a 502 error when Twilio Verify start returns a non-2xx response', async () => {
    process.env.TWILIO_ACCOUNT_SID = 'AC_TEST_SID';
    process.env.TWILIO_AUTH_TOKEN = 'bad_token';
    process.env.TWILIO_VERIFY_SERVICE_SID = 'VA_TEST_SERVICE';

    global.fetch = (async () =>
      new Response(
        JSON.stringify({
          code: 20003,
          message: 'Authenticate',
          status: 401,
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    await assert.rejects(
      () => smsService.sendVerificationSms('+15551234567'),
      (err: any) => {
        assert.strictEqual(err.statusCode, 502);
        assert.strictEqual(err.twilioCode, 20003);
        assert.match(
          err.message,
          /Twilio Verify \(sms\) start failed \(401 \(code 20003\)\): Authenticate/
        );
        return true;
      }
    );
  });

  it('checks an SMS OTP via Twilio Verify /VerificationCheck and handles approved, pending, 404, and 429', async () => {
    process.env.TWILIO_ACCOUNT_SID = 'AC_TEST_SID';
    process.env.TWILIO_AUTH_TOKEN = 'test_auth_token';
    process.env.TWILIO_VERIFY_SERVICE_SID = 'VA_TEST_SERVICE';

    // 1. Approved
    let capturedUrl = '';
    global.fetch = (async (url: string) => {
      capturedUrl = url;
      return new Response(JSON.stringify({ status: 'approved', valid: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const approved = await smsService.checkVerificationSms('+15551234567', '654321');
    assert.strictEqual(
      capturedUrl,
      'https://verify.twilio.com/v2/Services/VA_TEST_SERVICE/VerificationCheck'
    );
    assert.deepStrictEqual(approved, { ok: true });

    // 2. Wrong code (pending)
    global.fetch = (async () =>
      new Response(JSON.stringify({ status: 'pending', valid: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const pending = await smsService.checkVerificationSms('+15551234567', '000000');
    assert.deepStrictEqual(pending, { error: 'Invalid or expired OTP', status: 401 });

    // 3. Expired / not found (404)
    global.fetch = (async () =>
      new Response(JSON.stringify({ message: 'Not found', status: 404 }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const expired = await smsService.checkVerificationSms('+15551234567', '654321');
    assert.deepStrictEqual(expired, { error: 'Invalid or expired OTP', status: 401 });

    // 4. Rate limited (429)
    global.fetch = (async () =>
      new Response(JSON.stringify({ message: 'Max check attempts reached', status: 429 }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const rateLimited = await smsService.checkVerificationSms('+15551234567', '654321');
    assert.strictEqual(rateLimited.status, 429);
  });

  it('supports customSmsSender override in tests without Twilio env vars', async () => {
    const sent: any[] = [];
    smsService.setSmsSender({
      sendSms: async (msg) => {
        sent.push(msg);
        return { sid: 'SM_CUSTOM' };
      },
    });

    assert.strictEqual(smsService.hasCustomSmsSender(), true);
    const result = await smsService.sendOtpSms('+15551234567', '112233');
    assert.strictEqual(result.sid, 'SM_CUSTOM');
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].to, '+15551234567');
    assert.ok(sent[0].body.includes('112233'));
  });

  it('starts and checks an Email verification via Twilio Verify /Verifications (Channel=email)', async () => {
    process.env.TWILIO_ACCOUNT_SID = 'AC_TEST_SID';
    process.env.TWILIO_AUTH_TOKEN = 'test_auth_token';
    process.env.TWILIO_VERIFY_SERVICE_SID = 'VA_TEST_SERVICE';

    let capturedBody = '';
    global.fetch = (async (_url: string, init: any) => {
      capturedBody = init.body.toString();
      return new Response(
        JSON.stringify({ sid: 'VE_EMAIL_1', status: 'pending', channel: 'email' }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const startRes = await smsService.sendVerificationEmail('user@example.com');
    const startParams = new URLSearchParams(capturedBody);
    assert.strictEqual(startParams.get('To'), 'user@example.com');
    assert.strictEqual(startParams.get('Channel'), 'email');
    assert.strictEqual(startRes.sid, 'VE_EMAIL_1');

    global.fetch = (async () =>
      new Response(JSON.stringify({ status: 'approved', valid: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const checkRes = await smsService.checkVerificationEmail('user@example.com', '654321');
    assert.deepStrictEqual(checkRes, { ok: true });
  });

  it('falls back to SMTP + Redis when Twilio Verify email fails in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.ENV = 'production';
    process.env.TWILIO_ACCOUNT_SID = 'AC_TEST_SID';
    process.env.TWILIO_AUTH_TOKEN = 'test_auth_token';
    process.env.TWILIO_VERIFY_SERVICE_SID = 'VA_TEST_SERVICE';
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_USER = 'mailer@example.com';
    process.env.SMTP_PASS = 'app-pass';

    const store = new Map<string, string>();
    otpService.setClient({
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => {
        store.set(k, v);
        return 'OK';
      },
      del: async (k: string) => (store.delete(k) ? 1 : 0),
      incr: async (k: string) => {
        const next = (Number(store.get(k) || '0') || 0) + 1;
        store.set(k, String(next));
        return next;
      },
      expire: async () => 1,
      getDel: async (k: string) => {
        const v = store.get(k) ?? null;
        store.delete(k);
        return v;
      },
    });

    // Twilio Verify email returns 500
    global.fetch = (async () =>
      new Response(JSON.stringify({ message: 'Email channel unavailable' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const sentMail: any[] = [];
    const origCreateTransporter = emailService.createTransporter;
    // Temporarily stub nodemailer transporter via createTransporter? No, use SMTP fallback via mock?
    // Since emailService.hasCustomTransporter() skips Twilio Verify, test sendVerificationEmail failure
    // by intercepting nodemailer.createTransport:
    const nodemailer = require('nodemailer');
    const origCreateTransport = nodemailer.createTransport;
    nodemailer.createTransport = () => ({
      sendMail: async (mail: any) => {
        sentMail.push(mail);
        return { messageId: 'smtp-fallback-1' };
      },
    });

    const db = require('../models');
    const origFindOne = db.User.findOne;
    db.User.findOne = async () => null;

    try {
      const signupToken = 'tok_fallback_test';
      store.set(otpService.getSignupKey(signupToken), JSON.stringify({ phone: '+15551234567' }));

      const reqRes = await otpService.requestSignupEmailOtp(signupToken, 'fallback@example.com');
      assert.strictEqual(reqRes.ok, true);
      assert.strictEqual(sentMail.length, 1);
      assert.strictEqual(sentMail[0].to, 'fallback@example.com');

      const fallbackCode = await otpService.getOtp('fallback@example.com', 'signup');
      assert.ok(fallbackCode && fallbackCode.length === 6);

      const verifyRes = await otpService.verifySignupEmailOtp({
        signupToken,
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'fallback@example.com',
        code: fallbackCode,
      });
      assert.strictEqual(verifyRes.ok, true);
    } finally {
      nodemailer.createTransport = origCreateTransport;
      db.User.findOne = origFindOne;
      void origCreateTransporter;
    }
  });
});
