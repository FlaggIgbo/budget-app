import crypto = require('crypto');
import logger = require('../services/infrastructure/logger.service');
import metricsService = require('../services/infrastructure/metrics.service');

function readTrimmedHeader(req: any, name: string): string | null {
  const value = req.headers[name];
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed || null;
}

// Attach request_id & AsyncLocalStorage log context to every HTTP request,
// record Prometheus HTTP metrics, and emit structured completion logs.
const requestLogger = (req, res, next) => {
  // Avoid self-noise on Prometheus /metrics scrapes
  if (req.path === '/metrics') {
    return next();
  }

  const requestId = readTrimmedHeader(req, 'x-request-id') || `req_${crypto.randomUUID()}`;
  const incomingSessionId = readTrimmedHeader(req, 'x-session-id');

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startedAt = Date.now();
  metricsService.httpRequestsInFlight.inc();

  // Keep request/session IDs available to any logger call during this request
  logger.runWithLogContext(
    {
      request_id: requestId,
      session_id: incomingSessionId,
      user_id: null,
      method: req.method,
      path: req.path,
    },
    () => {
      // Runs after the HTTP response finishes so we can log status and timing
      res.on('finish', () => {
        metricsService.httpRequestsInFlight.dec();
        const ctx = logger.getLogContext();
        const durationMs = Date.now() - startedAt;
        const route = metricsService.normalizeRoute(req);
        metricsService.recordHttpRequest(req.method, route, res.statusCode, durationMs);

        const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';

        logger.emit(level, 'http_request', {
          method: req.method,
          path: req.originalUrl || req.path,
          route,
          status_code: res.statusCode,
          duration_ms: durationMs,
          session_id: req.session?.sessionId || ctx.session_id || null,
          user_id: req.user?.id || ctx.user_id || null,
          request_id: requestId,
        });
      });

      next();
    }
  );
};

export = requestLogger;
