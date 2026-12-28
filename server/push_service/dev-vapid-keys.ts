import fs = require('fs');
import path = require('path');

// ============================================================================
// DEVELOPMENT VAPID KEY PERSISTENCE
//
// Outside production `getVapidConfig()` generates a VAPID keypair in memory when the
// environment does not provide one. Those keys die with the process, and every restart
// therefore invalidates every stored `PushSubscription`: browsers bind a subscription to
// the `applicationServerKey`, and a signature from a different key is rejected with `403`.
// The result is that local development looks like "push stopped working" after each
// reload, and the stale rows linger because only `404`/`410` are self-healed.
//
// This module persists the generated pair into an env file (default: repo-root
// `.env.local`) so the same keys are reused across restarts. It never runs in the test
// suite and never overwrites unrelated lines in the file.
// ============================================================================

const PUBLIC_KEY_NAME = 'VAPID_PUBLIC_KEY';
const PRIVATE_KEY_NAME = 'VAPID_PRIVATE_KEY';
const PUBLIC_KEY_BYTES = 65; // uncompressed P-256 point
const PRIVATE_KEY_BYTES = 32;

interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
}

interface LoadOrCreateResult {
  keys: VapidKeyPair;
  /** `file` = loaded from an existing env file, `generated` = freshly created */
  source: 'file' | 'generated';
  /** True when the pair is known to survive restarts (loaded from, or written to, the file) */
  persisted: boolean;
  filePath: string | null;
}

function decodeBase64Url(value: string): Buffer | null {
  if (!value || typeof value !== 'string') {
    return null;
  }
  try {
    const normalized = value.trim().replace(/-/g, '+').replace(/_/g, '/');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
      return null;
    }
    const padLength = (4 - (normalized.length % 4)) % 4;
    return Buffer.from(normalized + '='.repeat(padLength), 'base64');
  } catch {
    return null;
  }
}

function isValidVapidPair(pair: Partial<VapidKeyPair> | null): boolean {
  if (!pair || !pair.publicKey || !pair.privateKey) {
    return false;
  }
  const publicKey = decodeBase64Url(pair.publicKey);
  const privateKey = decodeBase64Url(pair.privateKey);
  return Boolean(
    publicKey &&
    publicKey.length === PUBLIC_KEY_BYTES &&
    publicKey[0] === 0x04 &&
    privateKey &&
    privateKey.length === PRIVATE_KEY_BYTES
  );
}

function getDevEnvFilePath(): string {
  const configured = (process.env.VAPID_DEV_ENV_FILE || '').trim();
  if (configured) {
    return configured;
  }
  // server/push_service -> server -> repo root
  return path.resolve(__dirname, '../../..', '.env.local');
}

function parseEnvValue(rawValue: string): string {
  return rawValue.trim().replace(/^["']|["']$/g, '');
}

// Read the keypair out of an env file, if both values are present and well-formed
function readKeysFromEnvFile(filePath: string): VapidKeyPair | null {
  let contents: string;
  try {
    contents = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  const found: Partial<VapidKeyPair> = {};
  for (const line of contents.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const [, name, value] = match;
    if (name === PUBLIC_KEY_NAME) {
      found.publicKey = parseEnvValue(value);
    } else if (name === PRIVATE_KEY_NAME) {
      found.privateKey = parseEnvValue(value);
    }
  }

  return isValidVapidPair(found) ? (found as VapidKeyPair) : null;
}

// Write the keypair into the env file: replace existing assignments, otherwise append a block.
// Everything else in the file is preserved, and the file is created with owner-only access.
function persistKeysToEnvFile(
  filePath: string,
  keys: VapidKeyPair
): { written: boolean; error: string | null } {
  let contents = '';
  let existed = false;
  try {
    contents = fs.readFileSync(filePath, 'utf8');
    existed = true;
  } catch {
    // Missing file: start from an empty document
  }

  const assignment = (name: string, value: string) => `${name}=${value}`;
  let wrotePublic = false;
  let wrotePrivate = false;

  const lines = contents.split(/\r?\n/);
  const updated = lines.map((line) => {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/.exec(line);
    if (!match) {
      return line;
    }
    if (match[1] === PUBLIC_KEY_NAME) {
      wrotePublic = true;
      return assignment(PUBLIC_KEY_NAME, keys.publicKey);
    }
    if (match[1] === PRIVATE_KEY_NAME) {
      wrotePrivate = true;
      return assignment(PRIVATE_KEY_NAME, keys.privateKey);
    }
    return line;
  });

  if (!wrotePublic || !wrotePrivate) {
    if (updated.length > 0 && updated[updated.length - 1] === '') {
      updated.pop();
    }
    if (!existed || updated.length > 0) {
      updated.push('');
    }
    updated.push(
      '# Web Push VAPID keys (generated for local development; reused across restarts so',
      '# browser PushSubscriptions stay valid). Safe to delete to rotate local keys.',
      assignment(PUBLIC_KEY_NAME, keys.publicKey),
      assignment(PRIVATE_KEY_NAME, keys.privateKey),
      ''
    );
  }

  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, updated.join('\n'), { mode: 0o600 });
    // `mode` only applies on creation, so tighten an existing file explicitly
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Best effort: some filesystems (e.g. mounted volumes) do not support chmod
    }
    return { written: true, error: null };
  } catch (err) {
    return { written: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Returns a development VAPID keypair, reusing the one stored in the env file when possible.
 *
 * - `NODE_ENV=test` never touches disk: the suite stays hermetic and keys stay disposable.
 * - A corrupt/incomplete file is regenerated and rewritten rather than trusted.
 * - Any filesystem failure degrades to in-memory keys, which is exactly the old behaviour.
 *
 * The generator is injected so this module stays independent of `push.service`
 * (avoids a require cycle around `export =`).
 */
function loadOrCreateDevVapidKeys(options: {
  generate: () => VapidKeyPair;
  filePath?: string;
  environment?: string;
}): LoadOrCreateResult {
  const environment = (options.environment || process.env.NODE_ENV || '').trim().toLowerCase();
  if (environment === 'test') {
    return { keys: options.generate(), source: 'generated', persisted: false, filePath: null };
  }

  const filePath = options.filePath || getDevEnvFilePath();
  const existing = readKeysFromEnvFile(filePath);
  if (existing) {
    return { keys: existing, source: 'file', persisted: true, filePath };
  }

  const keys = options.generate();
  const { written } = persistKeysToEnvFile(filePath, keys);
  return { keys, source: 'generated', persisted: written, filePath };
}

export = {
  PUBLIC_KEY_NAME,
  PRIVATE_KEY_NAME,
  isValidVapidPair,
  getDevEnvFilePath,
  readKeysFromEnvFile,
  persistKeysToEnvFile,
  loadOrCreateDevVapidKeys,
};
