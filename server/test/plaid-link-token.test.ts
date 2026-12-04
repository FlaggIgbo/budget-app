import { describe, it, beforeEach, afterEach } from 'node:test';
import assert = require('node:assert');
import bankAdapter = require('../services/banking/plaid.adapter');
import bankService = require('../services/banking/bank.service');
import bankController = require('../controllers/bank.controller');

describe('Plaid Link Token Returning User Fields', () => {
  const originalFetch = global.fetch;
  const originalClientId = process.env.PLAID_CLIENT_ID;
  const originalSecret = process.env.PLAID_SECRET;
  const originalEnv = process.env.PLAID_ENV;

  let capturedPayloads: Array<Record<string, any>> = [];

  beforeEach(() => {
    capturedPayloads = [];
    process.env.PLAID_CLIENT_ID = 'test_client_id';
    process.env.PLAID_SECRET = 'test_secret';
    process.env.PLAID_ENV = 'sandbox';

    global.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      capturedPayloads.push(body);
      return new Response(
        JSON.stringify({
          link_token: 'link-sandbox-test-token',
          expiration: '2026-12-04T00:00:00Z',
          request_id: 'req-test-123',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalClientId === undefined) delete process.env.PLAID_CLIENT_ID;
    else process.env.PLAID_CLIENT_ID = originalClientId;
    if (originalSecret === undefined) delete process.env.PLAID_SECRET;
    else process.env.PLAID_SECRET = originalSecret;
    if (originalEnv === undefined) delete process.env.PLAID_ENV;
    else process.env.PLAID_ENV = originalEnv;
  });

  it('passes phone_number and email_address in user object when both are present', async () => {
    await bankAdapter.createLinkToken('user-123', {
      phone: '+15551234567',
      email: 'user@example.com',
    });

    assert.strictEqual(capturedPayloads.length, 1);
    assert.deepStrictEqual(capturedPayloads[0].user, {
      client_user_id: 'user-123',
      phone_number: '+15551234567',
      email_address: 'user@example.com',
    });
  });

  it('omits phone_number and email_address when null or omitted', async () => {
    await bankAdapter.createLinkToken('user-123', {
      phone: null,
      email: null,
    });
    await bankAdapter.createLinkToken('user-456');

    assert.strictEqual(capturedPayloads.length, 2);
    assert.deepStrictEqual(capturedPayloads[0].user, {
      client_user_id: 'user-123',
    });
    assert.strictEqual('phone_number' in capturedPayloads[0].user, false);
    assert.strictEqual('email_address' in capturedPayloads[0].user, false);

    assert.deepStrictEqual(capturedPayloads[1].user, {
      client_user_id: 'user-456',
    });
    assert.strictEqual('phone_number' in capturedPayloads[1].user, false);
    assert.strictEqual('email_address' in capturedPayloads[1].user, false);
  });

  it('omits only the null field when one of phone or email is present', async () => {
    await bankAdapter.createLinkToken('user-1', {
      phone: '+15551234567',
      email: null,
    });
    await bankAdapter.createLinkToken('user-2', {
      phone: null,
      email: 'only@example.com',
    });

    assert.deepStrictEqual(capturedPayloads[0].user, {
      client_user_id: 'user-1',
      phone_number: '+15551234567',
    });
    assert.strictEqual('email_address' in capturedPayloads[0].user, false);

    assert.deepStrictEqual(capturedPayloads[1].user, {
      client_user_id: 'user-2',
      email_address: 'only@example.com',
    });
    assert.strictEqual('phone_number' in capturedPayloads[1].user, false);
  });

  it('forwards req.user email and phone from controller through bankService', async () => {
    let jsonResponse: any = null;
    const req = {
      user: {
        id: 'user-789',
        phone: '+15559876543',
        email: 'controller@example.com',
      },
    };
    const res = {
      json(data: any) {
        jsonResponse = data;
      },
    };
    let nextErr: any = null;

    await bankController.createLinkToken(req, res, (err: any) => {
      nextErr = err;
    });

    assert.strictEqual(nextErr, null);
    assert.strictEqual(jsonResponse.link_token, 'link-sandbox-test-token');
    assert.strictEqual(capturedPayloads.length, 1);
    assert.deepStrictEqual(capturedPayloads[0].user, {
      client_user_id: 'user-789',
      phone_number: '+15559876543',
      email_address: 'controller@example.com',
    });

    await bankService.createLinkToken('user-000', { phone: null, email: 'svc@example.com' });
    assert.deepStrictEqual(capturedPayloads[1].user, {
      client_user_id: 'user-000',
      email_address: 'svc@example.com',
    });
  });
});
