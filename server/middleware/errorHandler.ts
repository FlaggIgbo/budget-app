import posthogErrors = require('../services/infrastructure/posthog-errors.service');
import logger = require('../services/infrastructure/logger.service');

// Catch any errors, report to PostHog & structured logger with session_id, and send error response
const errorHandler = (err, req, res, _next) => {
  const ctx = logger.getLogContext();
  const sessionId = req?.session?.sessionId || ctx.session_id || null;
  const userId = req?.user?.id || ctx.user_id || null;
  const requestId = req?.requestId || ctx.request_id || null;

  posthogErrors.captureException(err, {
    event: 'unhandled_error',
    path: req?.originalUrl || req?.path,
    method: req?.method,
    status_code: err.statusCode || 500,
    userId,
    sessionId,
    requestId,
  });

  const statusCode = err.statusCode || 500;
  res.status(statusCode).json({
    success: false,
    message: err.message || 'Internal server error',
  });
};

export = errorHandler;
