# Runbook: Web Push Notifications

How Web Push is configured, how to verify it end to end, and what to do when alerts
stop arriving. The server sends its own Web Push implementation (RFC 8291 `aes128gcm`
payloads, RFC 8292 VAPID `ES256` authorization) — there is no vendor SDK, so the only
external requirement is a valid VAPID keypair.

## Why this runbook exists

A deployment with no VAPID keys does not error. `sendToSubscription()` returns
`status: 'failed'` per device and the consumer discards the result, so the API looks
healthy while delivering zero notifications. Because of that, the server now treats
missing VAPID keys as a **startup-time** problem: `startServer()` calls
`pushConfigCheck.assertPushNotificationsConfigured()` and exits when push cannot work.

## 1. Generate a keypair (once per environment)

From `server/`:

```bash
npm run push:keygen
# or directly:
node --import tsx -e "console.log(require('./push_service').pushService.generateVapidKeys())"
```

Output is `{ publicKey, privateKey }` in base64url. Set them in the deploy environment:

| Variable                  | Example                          | Notes                                                             |
| ------------------------- | -------------------------------- | ----------------------------------------------------------------- |
| `VAPID_PUBLIC_KEY`        | `BEl62iUYgU…`                    | 65-byte uncompressed P-256 point, base64url                       |
| `VAPID_PRIVATE_KEY`       | `p6Cn…`                          | 32 bytes, base64url — **secret**                                  |
| `VAPID_SUBJECT`           | `mailto:support@budgetapp.local` | Contact URI pushed to the push service                            |
| `PUSH_ALLOW_UNCONFIGURED` | `false`                          | `true` only to boot an environment that intentionally has no push |

Generate the pair **once per environment** and reuse it. Rotating the keys invalidates
every stored subscription: browsers bind a `PushSubscription` to the
`applicationServerKey`, and push services reject a signature from a different key with
`403`.

## 2. Verify

1. `GET /api/config` must report:

   ```json
   { "pushConfigured": true, "pushEphemeral": false, "pushConfigError": null }
   ```

   `pushEphemeral: true` means the process generated throwaway keys (development only).
   `pushConfigured: false` means startup should have failed — if the server is up, it was
   started with `PUSH_ALLOW_UNCONFIGURED=true`.

2. `GET /metrics` (needs `Authorization: Bearer $METRICS_AUTH_TOKEN`) will report
   `budget_app_push_jobs_total` once the push telemetry follow-up PR is merged and push
   jobs run.

3. In the app: **Profile → Notifications → Enable Notifications**, then **Send Test**.
   `GET /api/push/subscriptions` should show one device with a fresh `lastUsedAt`.

4. Expect a notification in the OS/browser notification center. A `404`/`410` from the
   push service means the browser dropped the subscription (self-healed: the row is
   deleted on the next send).

## 3. When alerts stop arriving

Work down this list — it is ordered by how often each cause is the culprit:

| Symptom                                               | Likely cause                                                       | Action                                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `pushConfigured: false`, server booted anyway         | `PUSH_ALLOW_UNCONFIGURED=true`                                     | Set the VAPID keys, remove the override                                                 |
| `push_jobs_total{status="no_subscriptions"}` climbing | User never opted in on a device                                    | Enable notifications on the device (Profile, or the budget alert prompt)                |
| `status="deduplicated"` for real alerts               | Redis dedupe key already claimed for the month                     | Expected: the monthly ledger means one alert per category/threshold                     |
| `status="retry_needed"` / `dead_lettered`             | Push service 429/5xx, or VAPID/keys mismatch                       | Check `budget_app_push_notifications.dlq`, the push service status, then re-verify keys |
| Deliveries fail with `403`                            | VAPID keys rotated, or a different keypair signed the subscription | Re-subscribe affected devices (see ADR 0011 once merged)                                |
| Browser shows nothing but rows say delivered          | OS-level notification permission for the browser itself            | Check browser/OS notification settings                                                  |

## 4. Local development

Outside production, keys are auto-generated in memory when the env vars are absent, so
`/api/config` reports `pushEphemeral: true`. Those keys rotate on every restart, which
makes existing browser subscriptions fail with `403`. Two options:

- run the server once, copy the generated pair into `server/.env` (or the root
  `.env.local`) and restart, or
- re-enable notifications on the device after each restart.

## References

- ADR 0003 — sync idempotency and transactional outbox (how alert events are published)
- ADR 0009 — monthly category budgets and rollover
- ADR 0010 — idempotent budget threshold alerts (once merged)
