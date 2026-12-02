import envConfigModule = require('../../config/env.config');
const { getEnvConfig } = envConfigModule;
import logger = require('./logger.service');

// ============================================================================
// ERROR & ISSUE LOGGING SERVICE
// Centralizes exception and message reporting across the backend server.
// Automatically correlates events with session_id, user_id, and request_id
// via logger.service.
// ============================================================================

let initialized = false;
const capturedEvents = [];

// Initialize error & telemetry reporting when SENTRY_DSN is provided
function initSentry() {
  const { sentryDsn, appEnv } = getEnvConfig();
  if (!sentryDsn) {
    return { initialized: false, environment: appEnv };
  }

  initialized = true;
  return {
    initialized: true,
    environment: appEnv,
  };
}

// Report an unhandled or caught exception (with session_id & user_id context)
function captureException(error, context: Record<string, any> = {}) {
  const logCtx = logger.getLogContext();
  const enrichedContext = {
    session_id: context.session_id ?? context.sessionId ?? logCtx.session_id ?? null,
    user_id: context.user_id ?? context.userId ?? logCtx.user_id ?? null,
    request_id: context.request_id ?? context.requestId ?? logCtx.request_id ?? null,
    ...context,
  };

  const event = {
    type: 'exception',
    message: error?.message || String(error),
    stack: error?.stack || null,
    context: enrichedContext,
    timestamp: new Date().toISOString(),
  };

  capturedEvents.push(event);

  logger.error(event.message, {
    event: 'captured_exception',
    stack: event.stack,
    ...enrichedContext,
  });

  return event;
}

// Log an informational or warning issue (with session_id & user_id context)
function captureMessage(
  message,
  level: 'debug' | 'info' | 'warn' | 'error' = 'info',
  context: Record<string, any> = {}
) {
  const logCtx = logger.getLogContext();
  const enrichedContext = {
    session_id: context.session_id ?? context.sessionId ?? logCtx.session_id ?? null,
    user_id: context.user_id ?? context.userId ?? logCtx.user_id ?? null,
    request_id: context.request_id ?? context.requestId ?? logCtx.request_id ?? null,
    ...context,
  };

  const event = {
    type: 'message',
    level,
    message,
    context: enrichedContext,
    timestamp: new Date().toISOString(),
  };

  capturedEvents.push(event);

  logger.emit(level, message, {
    event: 'captured_message',
    ...enrichedContext,
  });

  return event;
}

function getCapturedEvents() {
  return capturedEvents;
}

function clearCapturedEvents() {
  capturedEvents.length = 0;
}

export = {
  initSentry,
  captureException,
  captureMessage,
  getCapturedEvents,
  clearCapturedEvents,
  isInitialized: () => initialized,
};
