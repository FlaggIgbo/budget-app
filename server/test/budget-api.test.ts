import { describe, it, before, after } from 'node:test';
import assert = require('node:assert');
import app = require('../app');
import db = require('../models');
import request = require('./helpers/httpClient');
import sessionService = require('../services/authentication/session.service');
import { runMigrations } from '../services/infrastructure/migration-runner';

describe('Budgets REST API', () => {
  let testUser: { id: string; destroy: () => Promise<void> };
  const sessionToken = 'test-budgets-api-session';
  const originalVerify = sessionService.verifySessionToken;

  before(async () => {
    process.env.NODE_ENV = 'test';
    await runMigrations(db.sequelize);

    const suffix = Date.now().toString().slice(-7);
    testUser = await db.User.create({
      firstName: 'Budget',
      lastName: 'ApiUser',
      phone: `+1555${suffix}`,
      email: `budget.api.${suffix}@example.com`,
    });

    sessionService.verifySessionToken = async (token: string) => {
      if (token === sessionToken) {
        return {
          user: testUser,
          session: { sessionId: 'sess_budgets_api', ttlSeconds: 3600 },
        };
      }
      return { error: 'Not authenticated', status: 401 } as unknown as ReturnType<
        typeof originalVerify
      >;
    };
  });

  after(async () => {
    sessionService.verifySessionToken = originalVerify;
    if (testUser) {
      await testUser.destroy();
    }
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/budgets');
    assert.strictEqual(res.status, 401);
  });

  it('validates category, amount, and month inputs with 400', async () => {
    const badCat = await request(app)
      .put('/api/budgets/defaults/Transfer')
      .set('Cookie', `session=${sessionToken}`)
      .send({ amount: 500 });
    assert.strictEqual(badCat.status, 400);

    const badAmount = await request(app)
      .put('/api/budgets/defaults/Groceries')
      .set('Cookie', `session=${sessionToken}`)
      .send({ amount: -10 });
    assert.strictEqual(badAmount.status, 400);

    const badMonth = await request(app)
      .get('/api/budgets?month=2026-13')
      .set('Cookie', `session=${sessionToken}`);
    assert.strictEqual(badMonth.status, 400);
  });

  it('supports full CRUD for defaults, per-month overrides, and monthly snapshots', async () => {
    const encodedFood = encodeURIComponent('Food & Drink');

    // 1. Create recurring default for Food & Drink
    const putDefault = await request(app)
      .put(`/api/budgets/defaults/${encodedFood}`)
      .set('Cookie', `session=${sessionToken}`)
      .send({ amount: 300, startMonth: '2026-01' });
    assert.strictEqual(putDefault.status, 200);
    assert.strictEqual(putDefault.body.category, 'Food & Drink');
    assert.strictEqual(putDefault.body.amount, 300);

    // 2. Create per-month override for February
    const putOverride = await request(app)
      .put(`/api/budgets/months/2026-02/${encodedFood}`)
      .set('Cookie', `session=${sessionToken}`)
      .send({ amount: 450 });
    assert.strictEqual(putOverride.status, 200);
    assert.strictEqual(putOverride.body.month, '2026-02');
    assert.strictEqual(putOverride.body.amount, 450);
    assert.strictEqual(putOverride.body.isOverride, true);

    // 3. Fetch February snapshot
    const getFeb = await request(app)
      .get('/api/budgets?month=2026-02&tz=America/Chicago')
      .set('Cookie', `session=${sessionToken}`);
    assert.strictEqual(getFeb.status, 200);
    assert.strictEqual(getFeb.body.month, '2026-02');
    assert.strictEqual(getFeb.body.categories.length, 1);
    assert.strictEqual(getFeb.body.categories[0].target, 450);
    assert.strictEqual(getFeb.body.categories[0].carryOver, 300);
    assert.strictEqual(getFeb.body.summary.remainingBudget, 750);

    // 4. Delete February override -> 204, second delete -> 404
    const delOverride = await request(app)
      .delete(`/api/budgets/months/2026-02/${encodedFood}`)
      .set('Cookie', `session=${sessionToken}`);
    assert.strictEqual(delOverride.status, 204);

    const delOverrideAgain = await request(app)
      .delete(`/api/budgets/months/2026-02/${encodedFood}`)
      .set('Cookie', `session=${sessionToken}`);
    assert.strictEqual(delOverrideAgain.status, 404);

    // 5. Delete recurring default -> 204, second delete -> 404
    const delDefault = await request(app)
      .delete(`/api/budgets/defaults/${encodedFood}`)
      .set('Cookie', `session=${sessionToken}`);
    assert.strictEqual(delDefault.status, 204);

    const delDefaultAgain = await request(app)
      .delete(`/api/budgets/defaults/${encodedFood}`)
      .set('Cookie', `session=${sessionToken}`);
    assert.strictEqual(delDefaultAgain.status, 404);
  });
});
