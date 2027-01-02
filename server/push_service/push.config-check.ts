import envConfigModule = require('../config/env.config');
const { getEnvConfig } = envConfigModule;
import posthogErrors = require('../services/infrastructure/posthog-errors.service');
import pushService = require('./push.service');

// ============================================================================
// WEB PUSH CONFIGURATION GUARD (FAIL LOUD, NOT PER DELIVERY)
//
// Without VAPID credentials every single delivery attempt fails inside
// `sendToSubscription()` with `status: 'failed'` and the reason is dropped by the
// consumer, so a deployment can look healthy while sending zero notifications.
// This guard turns that silent, per-delivery failure into one loud, startup-time
// signal:
//
//   - production without VAPID keys  -> refuse to start (exit 1) unless the
//     operator explicitly opts out with PUSH_ALLOW_UNCONFIGURED=true
//   - development without VAPID keys -> allowed, but the ephemeral keys are called
//     out as a warning because they rotate on restart and invalidate devices
//
// The public `/api/config` payload mirrors the same state as `pushConfigured` /
// `pushConfigError` so the client can surface it instead of only logging it.
// ============================================================================

const ALLOW_UNCONFIGURED_ENV = 'PUSH_ALLOW_UNCONFIGURED';

const TRUTHY = ['1', 'true', 'yes', 'on'];

interface PushConfigStatus {
  /** True when startup may continue (configured, or explicitly allowed to run without push) */
  ok: boolean;
  /** True when VAPID signing credentials are usable */
  configured: boolean;
  /** True when keys were generated in-memory and will rotate on the next restart */
  ephemeral: boolean;
  /** Human-readable reason when push delivery is unavailable */
  reason: string | null;
}

function isUnconfiguredPushAllowed(): boolean {
  const raw = String(process.env[ALLOW_UNCONFIGURED_ENV] || '')
    .trim()
    .toLowerCase();
  return TRUTHY.includes(raw);
}

/**
 * Verifies that Web Push can actually deliver before the server starts serving.
 *
 * Returns a status object when startup may continue, and throws when the server is
 * running in production without VAPID credentials and without an explicit override.
 */
function assertPushNotificationsConfigured(): PushConfigStatus {
  const vapid = pushService.getVapidConfig();
  const envConfig = getEnvConfig();

  // Case 1: Dev/test auto-generated keys in memory (works now, but breaks after restart)
  if (vapid.configured && vapid.ephemeral) {
    posthogErrors.captureMessage(
      'Web Push is using ephemeral VAPID keys; stored devices will stop receiving notifications after a restart',
      'warn',
      {
        service: 'push_service.config',
        action: 'assertPushNotificationsConfigured',
        environment: envConfig.appEnv,
      }
    );
    return {
      ok: true,
      configured: true,
      ephemeral: true,
      reason: null,
    };
  }

  // Case 2: Env vars are present — verify the keypair is actually valid and matching
  let failureReason: string;
  if (vapid.configured && vapid.publicKey && vapid.privateKey) {
    const validation = pushService.validateVapidKeypair(
      vapid.publicKey,
      vapid.privateKey,
      vapid.subject
    );
    if (validation.valid) {
      return {
        ok: true,
        configured: true,
        ephemeral: false,
        reason: null,
      };
    }
    failureReason = `Web Push VAPID keys are invalid: ${validation.reason}`;
  } else {
    failureReason =
      'Web Push cannot deliver notifications: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not configured. ' +
      'Generate a pair with `npm run push:keygen` (from server/) ' +
      'and set them in the deploy environment (see docs/runbooks/web-push-notifications.md).';
  }

  // Case 3: Operator intentionally opted out of Web Push — warn only (no error-level noise)
  if (isUnconfiguredPushAllowed()) {
    posthogErrors.captureMessage(
      `${ALLOW_UNCONFIGURED_ENV} is set; starting without Web Push delivery (${failureReason})`,
      'warn',
      {
        service: 'push_service.config',
        action: 'assertPushNotificationsConfigured',
        environment: envConfig.appEnv,
        isProduction: envConfig.isProduction,
      }
    );
    return {
      ok: true,
      configured: false,
      ephemeral: false,
      reason: failureReason,
    };
  }

  // Case 4: Unconfigured or invalid keys with no override — log an error and abort startup
  const err = new Error(failureReason) as Error & { code?: string };
  err.code = 'PUSH_NOT_CONFIGURED';

  posthogErrors.captureMessage(`Web Push delivery is disabled: ${failureReason}`, 'error', {
    service: 'push_service.config',
    action: 'assertPushNotificationsConfigured',
    environment: envConfig.appEnv,
    isProduction: envConfig.isProduction,
  });

  throw err;
}

export = {
  ALLOW_UNCONFIGURED_ENV,
  isUnconfiguredPushAllowed,
  assertPushNotificationsConfigured,
};
