import { describe, it, before, after } from 'node:test';
import assert = require('node:assert');
import app = require('../app');
import db = require('../models');
import request = require('./helpers/httpClient');
import { createMockAmqpBroker } from './helpers/mockAmqp';
import sessionService = require('../services/authentication/session.service');
import eventBus = require('../services/events/eventBus.service');
import { runMigrations } from '../services/infrastructure/migration-runner';

describe('Rules REST API', () => {
  let testUser: any;
  let mockAmqp: any;
  const sessionToken = 'test-rules-api-session';

  before(async () => {
    process.env.NODE_ENV = 'test';
    await runMigrations(db.sequelize);

    mockAmqp = createMockAmqpBroker();
    eventBus.setChannelFactory(mockAmqp.channelFactory);

    const suffix = Date.now().toString().slice(-7);
    testUser = await db.User.create({
      firstName: 'Rules',
      lastName: 'ApiUser',
      phone: `+1555${suffix}`,
      email: `rules.api.${suffix}@example.com`,
    });

    sessionService.verifySessionToken = async (token: string) => {
      if (token === sessionToken) {
        return {
          user: testUser,
          session: { sessionId: 'sess_rules_api', ttlSeconds: 3600 },
        };
      }
      return { error: 'Not authenticated', status: 401 } as any;
    };
  });

  after(() => {
    eventBus.setChannelFactory(null);
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/bank/rules');
    assert.strictEqual(res.status, 401);
  });

  it('creates, lists, updates, reorders, applies, and deletes rules', async () => {
    // 1. Initially empty
    const listInitial = await request(app)
      .get('/api/bank/rules')
      .set('Cookie', `session=${sessionToken}`);
    assert.strictEqual(listInitial.status, 200);
    assert.strictEqual(listInitial.body.length, 0);

    // 2. Reject missing name
    const failName = await request(app)
      .post('/api/bank/rules')
      .set('Cookie', `session=${sessionToken}`)
      .send({
        conditions: [{ field: 'merchant', operator: 'contains', value: 'target' }],
        action: { type: 'SET_CATEGORY', targetCategory: 'Groceries' },
      });
    assert.strictEqual(failName.status, 400);

    // 3. Reject invalid category
    const failCat = await request(app)
      .post('/api/bank/rules')
      .set('Cookie', `session=${sessionToken}`)
      .send({
        name: 'Target Groceries',
        conditions: [{ field: 'merchant', operator: 'contains', value: 'target' }],
        action: { type: 'SET_CATEGORY', targetCategory: 'InvalidCategoryName' },
      });
    assert.strictEqual(failCat.status, 400);

    // 4. Create Rule 1: Target -> Groceries
    const createRes1 = await request(app)
      .post('/api/bank/rules')
      .set('Cookie', `session=${sessionToken}`)
      .send({
        name: 'Target Groceries',
        conditions: [{ field: 'merchant', operator: 'contains', value: 'target' }],
        action: { type: 'SET_CATEGORY', targetCategory: 'Groceries' },
      });
    assert.strictEqual(createRes1.status, 201);
    const rule1 = createRes1.body.rule;
    assert.ok(rule1.id);
    assert.strictEqual(rule1.name, 'Target Groceries');
    assert.strictEqual(rule1.priority, 0);

    // 5. Create Rule 2: Shell -> Transportation (with applyToPast)
    const createRes2 = await request(app)
      .post('/api/bank/rules')
      .set('Cookie', `session=${sessionToken}`)
      .send({
        name: 'Shell Gas',
        conditions: [{ field: 'merchant', operator: 'contains', value: 'shell' }],
        action: { type: 'SET_CATEGORY', targetCategory: 'Transportation' },
        applyToPast: true,
      });
    assert.strictEqual(createRes2.status, 201);
    const rule2 = createRes2.body.rule;
    assert.ok(rule2.id);
    assert.strictEqual(createRes2.body.backfillEnqueued, true);

    // 6. List rules (should have 2 rules ordered by priority)
    const listRes = await request(app)
      .get('/api/bank/rules')
      .set('Cookie', `session=${sessionToken}`);
    assert.strictEqual(listRes.status, 200);
    assert.strictEqual(listRes.body.length, 2);
    assert.strictEqual(listRes.body[0].id, rule1.id);
    assert.strictEqual(listRes.body[1].id, rule2.id);

    // 7. Update Rule 1 name and target category
    const patchRes = await request(app)
      .patch(`/api/bank/rules/${rule1.id}`)
      .set('Cookie', `session=${sessionToken}`)
      .send({
        name: 'Target Shopping',
        action: { type: 'SET_CATEGORY', targetCategory: 'Shopping' },
      });
    assert.strictEqual(patchRes.status, 200);
    assert.strictEqual(patchRes.body.rule.name, 'Target Shopping');
    assert.strictEqual(patchRes.body.rule.action.targetCategory, 'Shopping');

    // 8. Reorder rules: put rule2 first
    const reorderRes = await request(app)
      .put('/api/bank/rules/reorder')
      .set('Cookie', `session=${sessionToken}`)
      .send({ ruleIds: [rule2.id, rule1.id] });
    assert.strictEqual(reorderRes.status, 200);
    assert.strictEqual(reorderRes.body[0].id, rule2.id);
    assert.strictEqual(reorderRes.body[0].priority, 0);
    assert.strictEqual(reorderRes.body[1].id, rule1.id);
    assert.strictEqual(reorderRes.body[1].priority, 1);

    // 9. Explicitly trigger backfill for rule1
    const applyRes = await request(app)
      .post(`/api/bank/rules/${rule1.id}/apply`)
      .set('Cookie', `session=${sessionToken}`)
      .send({ overwriteManual: false });
    assert.strictEqual(applyRes.status, 200);
    assert.strictEqual(applyRes.body.ruleId, rule1.id);

    // 10. Delete Rule 1
    const deleteRes = await request(app)
      .delete(`/api/bank/rules/${rule1.id}`)
      .set('Cookie', `session=${sessionToken}`);
    assert.strictEqual(deleteRes.status, 204);

    // 11. List again: only rule2 remains
    const listFinal = await request(app)
      .get('/api/bank/rules')
      .set('Cookie', `session=${sessionToken}`);
    assert.strictEqual(listFinal.status, 200);
    assert.strictEqual(listFinal.body.length, 1);
    assert.strictEqual(listFinal.body[0].id, rule2.id);

    // Cleanup
    await db.Rule.destroy({ where: { userId: testUser.id } });
    await testUser.destroy();
  });
});
