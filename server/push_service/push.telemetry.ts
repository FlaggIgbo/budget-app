import client = require('prom-client');
import metricsService = require('../services/infrastructure/metrics.service');
import logger = require('../services/infrastructure/logger.service');

// ============================================================================
// PUSH JOB TELEMETRY
// The push consumer used to discard the result of every job: `deliveredCount`,
// `prunedCount`, `failedEndpoints`, `deduplicated` and `no_subscriptions` were
// computed and then dropped, so "zero notifications delivered because nobody
// subscribed" was indistinguishable from "everything worked".
//
// Every processed job now produces exactly one structured log line and bumps
// Prometheus counters, so the remaining failure modes are diagnosable from
// `/metrics` and the log stream without touching the delivery path.
// ============================================================================

const KNOWN_STATUSES = [
  'completed',
  'deduplicated',
  'no_subscriptions',
  'retry_needed',
  'failed',
] as const;

type PushJobStatus = (typeof KNOWN_STATUSES)[number];

// Bounded label set: job.source is free-form ("sync:plaid", "budget:threshold", ...)
const KNOWN_SOURCES = [
  'budget',
  'sync',
  'plaid',
  'checking_deposit',
  'manual_test',
  'system',
  'other',
] as const;

type PushJobSource = (typeof KNOWN_SOURCES)[number];

const pushJobsTotal = new client.Counter({
  name: 'budget_app_push_jobs_total',
  help: 'Push notification jobs processed, by outcome and source',
  labelNames: ['status', 'source'] as const,
  registers: [metricsService.register],
});

const pushEndpointDeliveriesTotal = new client.Counter({
  name: 'budget_app_push_endpoint_deliveries_total',
  help: 'Individual device delivery attempts, by outcome',
  labelNames: ['outcome'] as const,
  registers: [metricsService.register],
});

function normalizeStatus(rawStatus): PushJobStatus {
  const status = String(rawStatus || '').trim();
  return (KNOWN_STATUSES as readonly string[]).includes(status)
    ? (status as PushJobStatus)
    : 'failed';
}

function normalizeSource(rawSource): PushJobSource {
  const source = String(rawSource || '')
    .trim()
    .toLowerCase();
  if (!source) {
    return 'system';
  }

  const prefix = source.split(':')[0];
  if (prefix === 'budget' || prefix === 'sync' || prefix === 'plaid') {
    return prefix;
  }
  if (source.includes('checking_deposit')) {
    return 'checking_deposit';
  }
  if (prefix === 'manual_test' || source === 'manual_test') {
    return 'manual_test';
  }
  if (prefix === 'system') {
    return 'system';
  }
  return 'other';
}

function logLevelForStatus(status: PushJobStatus): 'info' | 'warn' | 'error' {
  // `completed` is the only outcome that means a human received something.
  if (status === 'completed') {
    return 'info';
  }
  // `deduplicated` is expected (the ledger already alerted this month); the rest
  // mean a notification was not delivered and deserve attention.
  return status === 'deduplicated' ? 'info' : 'warn';
}

/**
 * Records one structured log line plus Prometheus counters for a processed push job.
 * Never throws: telemetry must not be able to fail a delivery.
 */
function recordPushJobOutcome(job, result) {
  const status = normalizeStatus(result?.status);
  const source = normalizeSource(job?.source);

  const deliveredCount = Number(result?.deliveredCount) || 0;
  const prunedCount = Number(result?.prunedCount) || 0;
  const retryableCount = Array.isArray(result?.retryableEndpoints)
    ? result.retryableEndpoints.length
    : 0;
  const failedCount = Array.isArray(result?.failedEndpoints) ? result.failedEndpoints.length : 0;

  let entry = null;
  try {
    pushJobsTotal.inc({ status, source });
    if (deliveredCount > 0) {
      pushEndpointDeliveriesTotal.inc({ outcome: 'delivered' }, deliveredCount);
    }
    if (prunedCount > 0) {
      pushEndpointDeliveriesTotal.inc({ outcome: 'pruned' }, prunedCount);
    }
    if (retryableCount > 0) {
      pushEndpointDeliveriesTotal.inc({ outcome: 'retryable' }, retryableCount);
    }
    if (failedCount > 0) {
      pushEndpointDeliveriesTotal.inc({ outcome: 'failed' }, failedCount);
    }

    entry = logger.emit(logLevelForStatus(status), 'push_job_processed', {
      event: 'push_job_processed',
      pushStatus: status,
      pushSource: source,
      jobId: job?.id ?? null,
      userId: job?.userId ?? null,
      attempt: Number(job?.attempt) || 0,
      deliveredCount,
      prunedCount,
      retryableCount,
      failedCount,
    });
  } catch {
    // Telemetry must never break delivery
  }

  return { status, source, entry };
}

async function getPushJobCounts() {
  const metric = await pushJobsTotal.get();
  return metric.values.map((value) => ({
    status: value.labels.status,
    source: value.labels.source,
    count: value.value,
  }));
}

export = {
  KNOWN_STATUSES,
  KNOWN_SOURCES,
  pushJobsTotal,
  pushEndpointDeliveriesTotal,
  normalizeStatus,
  normalizeSource,
  recordPushJobOutcome,
  getPushJobCounts,
};
