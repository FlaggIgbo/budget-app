import crypto = require('crypto');
import db = require('../../models');
import envConfigModule = require('../../config/env.config');
const { getEnvConfig } = envConfigModule;

const DEFAULT_DEV_ENCRYPTION_KEY = 'budget-app-default-encryption-key';

// ============================================================================
// SECRETS VAULT
// Encrypts and decrypts Plaid access_tokens (one per Item / institution)
// ============================================================================

// Step 1: Turn our secret string into a 32-byte key for AES-256 encryption
function getEncryptionKey() {
  const rawSecret = (process.env.TOKEN_ENCRYPTION_KEY || '').trim();
  const isPlaceholder =
    !rawSecret ||
    rawSecret === DEFAULT_DEV_ENCRYPTION_KEY ||
    rawSecret.startsWith('your-') ||
    rawSecret.startsWith('your_');

  if (getEnvConfig().isProduction) {
    if (isPlaceholder || rawSecret.length < 32) {
      throw new Error(
        'TOKEN_ENCRYPTION_KEY must be set to a non-placeholder secret of at least 32 characters in production.'
      );
    }
  }

  return crypto
    .createHash('sha256')
    .update(rawSecret || DEFAULT_DEV_ENCRYPTION_KEY)
    .digest();
}

// Step 2: Encrypt a plain access_token before saving it to the database
function encryptToken(plainToken) {
  if (!plainToken) {
    return '';
  }

  const iv = crypto.randomBytes(16);
  const key = getEncryptionKey();
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);

  let encrypted = cipher.update(plainToken, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  // Store as "iv:ciphertext" so we have the IV when decrypting later
  return iv.toString('hex') + ':' + encrypted;
}

// Step 3: Decrypt a stored access_token when we need to call Plaid API
function decryptToken(storedToken) {
  if (!storedToken || !storedToken.includes(':')) {
    return storedToken;
  }

  try {
    const parts = storedToken.split(':');
    const iv = Buffer.from(parts[0], 'hex');
    const encryptedText = parts[1];
    const key = getEncryptionKey();

    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    let decrypted = decipher.update(encryptedText, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch {
    return storedToken;
  }
}

// Step 4: Save an encrypted access_token for one enrollment (institution)
async function storeEnrollmentToken(userId, { enrollmentId, accessToken, institutionName }) {
  const encryptedToken = encryptToken(accessToken);

  const [enrollment] = await db.Enrollment.findOrCreate({
    where: { enrollmentId },
    defaults: {
      accessToken: encryptedToken,
      institutionName: institutionName || null,
      userId,
    },
  });

  if (!enrollment.isNewRecord) {
    await enrollment.update({
      accessToken: encryptedToken,
      institutionName: institutionName || enrollment.institutionName,
      userId,
    });
  }

  return enrollment;
}

export = {
  encryptToken,
  decryptToken,
  storeEnrollmentToken,
};
