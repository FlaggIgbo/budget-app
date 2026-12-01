import envConfigModule = require('../../config/env.config');
const { getEnvConfig } = envConfigModule;
import logger = require('./logger.service');

// ============================================================================
// BETTER STACK SRE ERROR & ISSUE LOGGING SERVICE (https://betterstack.com/)
// Centralizes exception and message reporting across the backend server.
// Automatically correlates events with session_id, user_id, and request_id
// via logger.service and forwards structured logs to Better Stack when
// BETTERSTACK_SOURCE_TOKEN is configured.
// (Retains legacy `initSentry` export name for existing callers.)
// ============================================================================

let initialized = false;
const capturedEvents = [];

// Initialize Better Stack error & telemetry reporting when BETTERSTACK_SOURCE_TOKEN is provided
function initBetterStack() {
  const { betterStackSourceToken, betterStackIngestingHost, appEnv } = getEnvConfig();
  if (!betterStackSourceToken) {
    return { initialized: false, provider: 'betterstack', environment: appEnv };
  }

  initialized = true;
  return {
    initialized: true,
    provider: 'betterstack',
    ingestingHost: betterStackIngestingHost,
    environment: appEnv,
  };
}

// Report an unhandled or caught exception to Better Stack (with session_id & user_id context)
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
    provider: 'betterstack',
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

// Log an informational or warning issue to Better Stack (with session_id & user_id context)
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
    provider: 'betterstack',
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
  initBetterStack,
  initSentry: initBetterStack,
  captureException,
  captureMessage,
  getCapturedEvents,
  clearCapturedEvents,
  isInitialized: () => initialized,
};
