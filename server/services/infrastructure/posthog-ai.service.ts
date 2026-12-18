import { PostHog } from 'posthog-node';
import envConfigModule = require('../../config/env.config');

const { getEnvConfig } = envConfigModule;

interface AiGenerationCapture {
  distinctId: string;
  traceId: string;
  sessionId: string;
  provider?: 'gemini' | 'ollama';
  model: string;
  input: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  output?: string;
  inputTokens?: number;
  outputTokens?: number;
  latencySeconds: number;
  httpStatus?: number;
  error?: string;
}

const projectToken = (process.env.POSTHOG_PROJECT_TOKEN || '').trim();
const host = (process.env.POSTHOG_HOST || '').trim();
const isProduction = getEnvConfig().isProduction;
const posthog =
  projectToken && host
    ? new PostHog(projectToken, {
        host,
        privacyMode: false,
      })
    : null;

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

function captureAiGeneration(generation: AiGenerationCapture) {
  if (!posthog) {
    return;
  }

  try {
    posthog.capture({
      distinctId: generation.distinctId,
      event: '$ai_generation',
      properties: {
        $ai_trace_id: generation.traceId,
        $ai_session_id: generation.sessionId,
        $ai_model: generation.model,
        $ai_provider: generation.provider || 'gemini',
        $ai_input: generation.input,
        ...(generation.output
          ? { $ai_output_choices: [{ role: 'assistant', content: generation.output }] }
          : {}),
        ...(generation.inputTokens === undefined
          ? {}
          : { $ai_input_tokens: generation.inputTokens }),
        ...(generation.outputTokens === undefined
          ? {}
          : { $ai_output_tokens: generation.outputTokens }),
        $ai_latency: generation.latencySeconds,
        ...(generation.httpStatus === undefined ? {} : { $ai_http_status: generation.httpStatus }),
        ...(generation.error ? { $ai_is_error: true, $ai_error: generation.error } : {}),
        $ai_temperature: 0.4,
        $ai_max_tokens: 1024,
      },
    });
  } catch {
    // AI Observability must not affect the user's Gemini request.
  }
}

async function shutdown() {
  if (!posthog) {
    return;
  }

  try {
    await posthog.shutdown(3000);
  } catch {
    // Process shutdown must continue if telemetry cannot be flushed.
  }
}

export = {
  captureAiGeneration,
  shutdown,
};
