import { AsyncLocalStorage } from 'node:async_hooks';
import envConfigModule = require('../../config/env.config');
const { getEnvConfig } = envConfigModule;

// ============================================================================
// STRUCTURED LOGGER & BETTER STACK LOGS SERVICE
// Correlates every log line with request_id, session_id, and user_id via
// AsyncLocalStorage, emits JSON to stdout/stderr, and forwards logs to
// Better Stack (https://betterstack.com/) when BETTERSTACK_SOURCE_TOKEN is set.
// ============================================================================

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

interface LogContext {
  request_id?: string | null;
  session_id?: string | null;
  user_id?: string | number | null;
  method?: string;
  path?: string;
}

const logContextStorage = new AsyncLocalStorage<LogContext>();

function runWithLogContext<T>(initialContext: LogContext, fn: () => T): T {
  return logContextStorage.run({ ...initialContext }, fn);
}

function getLogContext(): LogContext {
  return logContextStorage.getStore() || {};
}

function updateLogContext(patch: Partial<LogContext>): void {
  const store = logContextStorage.getStore();
  if (store) {
    Object.assign(store, patch);
  }
}

function getBetterStackEndpoint(): string {
  const host = (process.env.BETTERSTACK_INGESTING_HOST || 'in.logs.betterstack.com')
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  return `https://${host}`;
}

function getLokiPushUrl(): string | null {
  const raw = (process.env.LOKI_URL || '').trim().replace(/\/+$/, '');
  if (!raw) {
    return null;
  }
  return raw.endsWith('/loki/api/v1/push') ? raw : `${raw}/loki/api/v1/push`;
}

function shipToLoki(payload: Record<string, any>): void {
  const pushUrl = getLokiPushUrl();
  if (!pushUrl || process.env.NODE_ENV === 'test') {
    return;
  }

  const timestampNs = `${BigInt(Date.now()) * 1000000n}`;
  const lokiBody = {
    streams: [
      {
        stream: {
          service: String(payload.service || 'budget-app-api'),
          environment: String(payload.environment || 'development'),
          level: String(payload.level || 'info'),
        },
        values: [[timestampNs, JSON.stringify(payload)]],
      },
    ],
  };

  fetch(pushUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(lokiBody),
  }).catch(() => {
    // Never let local Loki transport errors break application traffic
  });
}

function shipToBetterStack(payload: Record<string, any>): void {
  const sourceToken = (process.env.BETTERSTACK_SOURCE_TOKEN || '').trim();
  if (!sourceToken || process.env.NODE_ENV === 'test') {
    return;
  }

  // Fire-and-forget HTTP ingestion into Better Stack Logs
  fetch(getBetterStackEndpoint(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sourceToken}`,
    },
    body: JSON.stringify(payload),
  }).catch(() => {
    // Never let telemetry transport errors break application traffic
  });
}

function buildLogEntry(
  level: LogLevel,
  message: string,
  meta: Record<string, any> = {}
): Record<string, any> {
  const ctx = getLogContext();
  const { appEnv } = getEnvConfig();

  return {
    dt: new Date().toISOString(),
    level,
    service: 'budget-app-api',
    environment: appEnv,
    message,
    request_id: meta.request_id ?? ctx.request_id ?? null,
    session_id: meta.session_id ?? ctx.session_id ?? null,
    user_id: meta.user_id ?? ctx.user_id ?? null,
    ...meta,
  };
}

function emit(level: LogLevel, message: string, meta: Record<string, any> = {}) {
  const entry = buildLogEntry(level, message, meta);

  if (process.env.NODE_ENV !== 'test') {
    const serialized = JSON.stringify(entry);
    if (level === 'error') {
      console.error(serialized);
    } else if (level === 'warn') {
      console.warn(serialized);
    } else {
      console.log(serialized);
    }
  }

  shipToBetterStack(entry);
  shipToLoki(entry);
  return entry;
}

function debug(message: string, meta?: Record<string, any>) {
  return emit('debug', message, meta);
}

function info(message: string, meta?: Record<string, any>) {
  return emit('info', message, meta);
}

function warn(message: string, meta?: Record<string, any>) {
  return emit('warn', message, meta);
}

function error(message: string, meta?: Record<string, any>) {
  return emit('error', message, meta);
}

export = {
  runWithLogContext,
  getLogContext,
  updateLogContext,
  getBetterStackEndpoint,
  getLokiPushUrl,
  buildLogEntry,
  emit,
  debug,
  info,
  warn,
  error,
};
