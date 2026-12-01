import crypto = require('crypto');
import logger = require('../services/infrastructure/logger.service');
import metricsService = require('../services/infrastructure/metrics.service');

// Attach request_id & AsyncLocalStorage log context to every HTTP request,
// record Prometheus HTTP metrics, and emit structured completion logs.
const requestLogger = (req, res, next) => {
  // Avoid self-noise on Prometheus /metrics scrapes
  if (req.path === '/metrics') {
    return next();
  }

  const incomingRequestId =
    typeof req.headers['x-request-id'] === 'string' && req.headers['x-request-id'].trim()
      ? req.headers['x-request-id'].trim()
      : null;
  const requestId = incomingRequestId || `req_${crypto.randomUUID()}`;
  const incomingSessionId =
    typeof req.headers['x-session-id'] === 'string' && req.headers['x-session-id'].trim()
      ? req.headers['x-session-id'].trim()
      : null;

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startedAt = Date.now();
  metricsService.httpRequestsInFlight.inc();

  logger.runWithLogContext(
    {
      request_id: requestId,
      session_id: incomingSessionId,
      user_id: null,
      method: req.method,
      path: req.path,
    },
    () => {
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
