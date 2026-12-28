# ADR 0011 — Persist development VAPID keys across restarts

- **Status:** Accepted
- **Date:** 2026-12-27
- **Related:** ADR 0009 (budgets and rollover), ADR 0010 (idempotent budget threshold alerts)

## Context

Web Push has no vendor SDK here: `push_service/push.service.ts` signs an RFC 8292 `ES256`
JWT and encrypts an RFC 8291 `aes128gcm` payload itself. Every delivery is signed with a
VAPID keypair.

In production the pair comes from `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`. Outside
production, `getVapidConfig()` used to fall back to `generateVapidKeys()` and keep the
result in a module-level variable — i.e. **the keys were regenerated on every process
start**.

That is not a harmless dev convenience. A browser binds its `PushSubscription` to the
`applicationServerKey` it subscribed with, and the push service verifies the signature
against exactly that key. After a restart:

1. the server signs with a new key,
2. FCM/Mozilla/Apple answer `403` (VAPID key mismatch),
3. `sendToSubscription()` classifies `403` as a permanent failure, and since only `404`/`410`
   are self-healed, the stale row survives,
4. the developer sees "push stopped working" after every restart and has to re-enable
   notifications on every device.

The failure is also easy to misdiagnose as a code bug, because it appears exactly after a
restart — the moment you are testing a change.

## Decision

Persist the generated **development** keypair into an env file so the same pair is reused
for every subsequent boot.

- `push_service/dev-vapid-keys.ts` owns the concern:
  - `readKeysFromEnvFile()` parses `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` and validates
    them (65-byte uncompressed P-256 point, 32-byte scalar).
  - `persistKeysToEnvFile()` replaces existing assignments or appends a small commented
    block, **preserves every other line**, creates the parent directory, and forces mode
    `0600` because the private key is a secret.
  - `loadOrCreateDevVapidKeys()` tries the file first, regenerates over a corrupt or
    half-written pair, and degrades to in-memory keys if the filesystem refuses.
- Target file: `VAPID_DEV_ENV_FILE`, defaulting to repo-root `.env.local` (git-ignored).
- `getVapidConfig()` reports `ephemeral: false` once the pair is known to be persisted, so a
  persisted dev keypair stops triggering the "keys rotate on restart" warning added with the
  startup guard.
- The generator is **injected** into the module (`generate: () => VapidKeyPair`) instead of
  imported. `push.service.ts` uses `export =` (CommonJS), and having `dev-vapid-keys.ts`
  require it back would create a cycle that resolves to `undefined` at module init.

## Consequences

### Positive

- Local devices keep working across restarts; no more `403` storms while developing.
- `ephemeral: true` now means something precise: "this process holds keys that will be lost",
  which is only true if persistence failed.
- The file is additive and idempotent: existing `VAPID_*` assignments are replaced in place,
  so a developer can hand-edit the pair to match a deployed environment.

### Negative / accepted trade-offs

- A developer's `.env.local` now contains a private key. It is git-ignored, mode `0600`, and
  only ever a **development** key — never promoted to a deployed environment.
- Keys are validated by length and curve point prefix, not by proving the public key matches
  the private key. A mismatched pair would still fail deliveries; it is caught by the first
  `403` rather than at load time, which keeps the module dependency-free.

### Neutral

- `NODE_ENV=test` never touches disk, so the suite stays hermetic and `resetEphemeralVapidKeys()`
  keeps producing disposable keys.
- Rotating local keys is now explicit: delete the two lines from `.env.local` and re-enable
  notifications on the affected devices.
