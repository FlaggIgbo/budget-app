import { PostHog } from 'posthog-node';
import envConfigModule = require('../../config/env.config');
const { getEnvConfig } = envConfigModule;
import logger = require('./logger.service');

// ============================================================================
// POSTHOG ERROR & ISSUE LOGGING SERVICE
// Centralizes exception and message reporting across the backend server.
// Correlates events with session_id, user_id, and request_id via logger.service,
// emits structured error logs (which ship to PostHog Logs), and reports
// exceptions to PostHog Error Tracking via posthog-node.
// ============================================================================

const projectToken = (process.env.POSTHOG_PROJECT_TOKEN || '').trim();
const host = (process.env.POSTHOG_HOST || '').trim();

const defaultClient =
  projectToken && host
    ? new PostHog(projectToken, {
        host,
        privacyMode: false,
      })
    : null;

let customClient: Pick<PostHog, 'captureException' | 'shutdown'> | null = null;
const capturedEvents: Array<Record<string, any>> = [];

function setClient(client: Pick<PostHog, 'captureException' | 'shutdown'> | null) {
  customClient = client;
}

function getClient() {
  if (customClient) {
    return customClient;
  }
  return process.env.NODE_ENV === 'test' ? null : defaultClient;
}

// Report an unhandled or caught exception (with session_id & user_id context)
function captureException(error: unknown, context: Record<string, any> = {}) {
  const logCtx = logger.getLogContext();
  const enrichedContext = {
    session_id: context.session_id ?? context.sessionId ?? logCtx.session_id ?? null,
    user_id: context.user_id ?? context.userId ?? logCtx.user_id ?? null,
    request_id: context.request_id ?? context.requestId ?? logCtx.request_id ?? null,
    ...context,
  };

  const errObj = error instanceof Error ? error : new Error(String(error));
  const event = {
    type: 'exception',
    message: errObj.message || String(error),
    stack: errObj.stack || null,
    context: enrichedContext,
    timestamp: new Date().toISOString(),
  };

  capturedEvents.push(event);

  logger.error(event.message, {
    event: 'captured_exception',
    stack: event.stack,
    ...enrichedContext,
  });

  const client = getClient();
  if (client) {
    const distinctId =
      enrichedContext.user_id != null
        ? String(enrichedContext.user_id)
        : enrichedContext.session_id
          ? String(enrichedContext.session_id)
          : 'anonymous';

    try {
      client.captureException(errObj, {
        distinctId,
        properties: {
          ...enrichedContext,
          service: 'budget-app-api',
          environment: getEnvConfig().appEnv,
        },
      });
    } catch {
      // Telemetry must not break application error handling
    }
  }

  return event;
}

// Log an informational or warning issue (with session_id & user_id context)
function captureMessage(
  message: string,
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

async function shutdown() {
  const client = customClient || defaultClient;
  if (!client) {
    return;
  }

  try {
    await client.shutdown(3000);
  } catch {
    // Process shutdown must continue if telemetry cannot be flushed.
  }
}

export = {
  captureException,
  captureMessage,
  getCapturedEvents,
  clearCapturedEvents,
  setClient,
  shutdown,
};
