import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs';
import envConfigModule = require('../../config/env.config');

const { getEnvConfig } = envConfigModule;

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const projectToken = (process.env.POSTHOG_PROJECT_TOKEN || '').trim();
const host = (process.env.POSTHOG_HOST || '').trim();
const { appEnv, isProduction } = getEnvConfig();

const provider =
  projectToken && host
    ? new LoggerProvider({
        resource: resourceFromAttributes({
          'service.name': 'budget-app-api',
          'deployment.environment': appEnv,
        }),
        processors: [
          new BatchLogRecordProcessor({
            exporter: new OTLPLogExporter({
              url: `${host.replace(/\/+$/, '')}/i/v1/logs`,
              headers: { Authorization: `Bearer ${projectToken}` },
              timeoutMillis: 3000,
            }),
          }),
        ],
      })
    : null;

const logger = provider?.getLogger('budget-app-posthog-logs');

if (!projectToken && !isProduction) {
  console.warn(
    'POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_PROJECT_TOKEN is configured'
  );
}

if (!host && !isProduction) {
  console.warn(
    'POSTHOG_HOST variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_HOST is configured'
  );
}

function emit(
  level: LogLevel,
  body: string,
  attributes: Record<string, string | number | boolean> = {}
) {
  logger?.emit({ severityText: level, body, attributes });
}

async function shutdown() {
  if (!provider) {
    return;
  }

  try {
    await provider.shutdown();
  } catch {
    // Process shutdown must continue if telemetry cannot be flushed.
  }
}

export = { emit, shutdown };
