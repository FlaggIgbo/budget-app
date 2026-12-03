import client = require('prom-client');

// ============================================================================
// PROMETHEUS METRICS SERVICE (/metrics)
// Exposes Node.js runtime metrics + HTTP request RPS, P50/P95/P99 latency
// histograms, status code counts, and in-flight requests for Grafana & k6.
// ============================================================================

const register = new client.Registry();

client.collectDefaultMetrics({
  register,
  prefix: '',
});

const httpRequestsTotal = new client.Counter({
  name: 'budget_app_http_requests_total',
  help: 'Total number of HTTP requests handled by Budget App API',
  labelNames: ['method', 'route', 'status_code'] as const,
  registers: [register],
});

const httpRequestDurationSeconds = new client.Histogram({
  name: 'budget_app_http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status_code'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register],
});

const httpRequestsInFlight = new client.Gauge({
  name: 'budget_app_http_requests_in_flight',
  help: 'Number of HTTP requests currently being processed',
  registers: [register],
});

// Normalize dynamic UUIDs and numeric IDs so Prometheus label cardinality stays bounded
function normalizeRoute(req: any): string {
  if (req?.route?.path) {
    return `${req.baseUrl || ''}${req.route.path}`;
  }
  const rawPath = String(req?.path || req?.originalUrl || '/').split('?')[0];
  return (
    rawPath
      // Replace UUIDs and numeric IDs with :id so metrics stay grouped per route
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
      .replace(/\/\d+(?=\/|$)/g, '/:id')
  );
}

function recordHttpRequest(method: string, route: string, statusCode: number, durationMs: number) {
  const labels = {
    method: String(method || 'GET').toUpperCase(),
    route: route || '/',
    status_code: String(statusCode || 200),
  };
  httpRequestsTotal.inc(labels);
  httpRequestDurationSeconds.observe(labels, Math.max(0, durationMs) / 1000);
}

async function getMetricsOutput() {
  return await register.metrics();
}

function getContentType() {
  return register.contentType;
}

export = {
  register,
  httpRequestsTotal,
  httpRequestDurationSeconds,
  httpRequestsInFlight,
  normalizeRoute,
  recordHttpRequest,
  getMetricsOutput,
  getContentType,
};
