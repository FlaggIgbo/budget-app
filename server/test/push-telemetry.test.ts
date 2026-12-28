// Push job telemetry: every processed job must emit one structured log line and
// bump bounded Prometheus counters, so silent non-delivery becomes diagnosable.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert = require('node:assert');

process.env.NODE_ENV = 'test';

import pushServiceModule = require('../push_service');
const { pushService, pushWorker } = pushServiceModule;
import pushTelemetry = require('../push_service/push.telemetry');
import metricsService = require('../services/infrastructure/metrics.service');
import db = require('../models');

async function counterValue(metricName: string, labels: Record<string, string>): Promise<number> {
  const metric = metricsService.register.getSingleMetric(metricName) as any;
  if (!metric) {
    return 0;
  }
  const data = await metric.get();
  const match = (data.values || []).find((value) =>
    Object.entries(labels).every(([key, expected]) => value.labels[key] === expected)
  );
  return match ? match.value : 0;
}

function baseJob(overrides: Record<string, any> = {}) {
  return {
    id: 'job_test_1',
    userId: 'user_telemetry_1',
    source: 'budget:threshold',
    notification: { title: 'Groceries budget at 80%', body: 'Spent $360 of $450', url: '/budgets' },
    dedupeKey: null,
    attempt: 0,
    ...overrides,
  };
}

describe('Push job telemetry', () => {
  beforeEach(() => {
    pushWorker.clearMemoryDedupeStore();
    pushWorker.setClient(null);
    pushService.setFetchImpl(null);
  });

  afterEach(() => {
    pushWorker.clearMemoryDedupeStore();
    pushWorker.setClient(null);
    pushService.setFetchImpl(null);
  });

  it('bumps the job counter and logs one line for a delivered job', async () => {
    const before = await counterValue('budget_app_push_jobs_total', {
      status: 'completed',
      source: 'budget',
    });

    const { status, source, entry } = pushTelemetry.recordPushJobOutcome(baseJob(), {
      status: 'completed',
      deliveredCount: 2,
      prunedCount: 1,
      retryableEndpoints: [],
      failedEndpoints: [],
    });

    assert.strictEqual(status, 'completed');
    assert.strictEqual(source, 'budget');
    assert.strictEqual(
      await counterValue('budget_app_push_jobs_total', { status: 'completed', source: 'budget' }),
      before + 1
    );

    assert.ok(entry, 'expected a structured log entry');
    assert.strictEqual(entry.level, 'info');
    assert.strictEqual(entry.message, 'push_job_processed');
    assert.strictEqual(entry.pushStatus, 'completed');
    assert.strictEqual(entry.pushSource, 'budget');
    assert.strictEqual(entry.deliveredCount, 2);
    assert.strictEqual(entry.prunedCount, 1);
    assert.strictEqual(entry.jobId, 'job_test_1');
  });

  it('tracks per-endpoint outcomes separately from job outcomes', async () => {
    const deliveredBefore = await counterValue('budget_app_push_endpoint_deliveries_total', {
      outcome: 'delivered',
    });
    const failedBefore = await counterValue('budget_app_push_endpoint_deliveries_total', {
      outcome: 'failed',
    });

    pushTelemetry.recordPushJobOutcome(baseJob({ source: 'sync:plaid' }), {
      status: 'retry_needed',
      deliveredCount: 1,
      prunedCount: 0,
      retryableEndpoints: [{ endpoint: 'https://fcm.googleapis.com/fcm/send/a', statusCode: 503 }],
      failedEndpoints: [{ endpoint: 'https://fcm.googleapis.com/fcm/send/b', statusCode: 400 }],
    });

    assert.strictEqual(
      await counterValue('budget_app_push_endpoint_deliveries_total', { outcome: 'delivered' }),
      deliveredBefore + 1
    );
    assert.strictEqual(
      await counterValue('budget_app_push_endpoint_deliveries_total', { outcome: 'failed' }),
      failedBefore + 1
    );
  });

  it('logs user-visible non-delivery (no subscriptions) at warn level', () => {
    const { entry } = pushTelemetry.recordPushJobOutcome(baseJob(), {
      status: 'no_subscriptions',
      deliveredCount: 0,
      prunedCount: 0,
      retryableEndpoints: [],
      failedEndpoints: [],
    });

    assert.strictEqual(entry.level, 'warn');
    assert.strictEqual(entry.pushStatus, 'no_subscriptions');
  });

  it('keeps labels bounded for free-form event sources', () => {
    assert.strictEqual(pushTelemetry.normalizeSource('budget:threshold'), 'budget');
    assert.strictEqual(pushTelemetry.normalizeSource('sync:plaid'), 'sync');
    assert.strictEqual(pushTelemetry.normalizeSource('plaid:item_error'), 'plaid');
    assert.strictEqual(pushTelemetry.normalizeSource('bank:checking_deposit'), 'checking_deposit');
    assert.strictEqual(pushTelemetry.normalizeSource('manual_test'), 'manual_test');
    assert.strictEqual(pushTelemetry.normalizeSource('some.future.event'), 'other');
    assert.strictEqual(pushTelemetry.normalizeSource(null), 'system');
  });

  it('normalizes unknown statuses instead of creating new label values', () => {
    assert.strictEqual(pushTelemetry.normalizeStatus('completed'), 'completed');
    assert.strictEqual(pushTelemetry.normalizeStatus('deduplicated'), 'deduplicated');
    assert.strictEqual(pushTelemetry.normalizeStatus('made_up'), 'failed');
    assert.strictEqual(pushTelemetry.normalizeStatus(undefined), 'failed');
  });

  it('records the outcome for every processPushJob exit path', async () => {
    // No subscriptions for this user -> the worker returns early with no_subscriptions
    db.PushSubscription.findAll = async () => [];

    const before = await counterValue('budget_app_push_jobs_total', {
      status: 'no_subscriptions',
      source: 'budget',
    });

    const result = await pushWorker.processPushJob(baseJob({ userId: 'user_telemetry_2' }));

    assert.strictEqual(result.status, 'no_subscriptions');
    assert.strictEqual(
      await counterValue('budget_app_push_jobs_total', {
        status: 'no_subscriptions',
        source: 'budget',
      }),
      before + 1
    );
  });

  it('records deduplicated outcomes without double counting deliveries', async () => {
    const before = await counterValue('budget_app_push_jobs_total', {
      status: 'deduplicated',
      source: 'budget',
    });

    const first = await pushWorker.processPushJob(
      baseJob({ userId: 'user_telemetry_3', dedupeKey: 'budget:Groceries:2026-12:80' })
    );
    const second = await pushWorker.processPushJob(
      baseJob({ userId: 'user_telemetry_3', dedupeKey: 'budget:Groceries:2026-12:80' })
    );

    assert.strictEqual(first.status, 'no_subscriptions');
    assert.strictEqual(second.status, 'deduplicated');
    assert.strictEqual(
      await counterValue('budget_app_push_jobs_total', {
        status: 'deduplicated',
        source: 'budget',
      }),
      before + 1
    );
  });
});
