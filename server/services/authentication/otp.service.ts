import type { ServiceResult } from '../../types';
import crypto = require('crypto');
import { createClient } from 'redis';
import db = require('../../models');
import envConfigModule = require('../../config/env.config');
const { getAppEnvironment } = envConfigModule;
import emailService = require('../communications/email.service');
import smsService = require('../communications/sms.service');
import logger = require('../infrastructure/logger.service');
import sessionService = require('./session.service');
import passkeyService = require('./passkey.service');

const OTP_PREFIX = 'otp:';
const OTP_ATTEMPTS_PREFIX = 'otp:attempts:';
const OTP_PHONE_RATE_LIMIT_PREFIX = 'otp:rl:phone:';
const OTP_IP_RATE_LIMIT_PREFIX = 'otp:rl:ip:';
const SIGNUP_PREFIX = 'signup:';
const DEFAULT_TTL_SECONDS = 5 * 60; // 5 minutes in seconds
const SIGNUP_TTL_SECONDS = 15 * 60; // 15 minutes in seconds
const OTP_RATE_LIMIT_WINDOW_SECONDS = 15 * 60; // 15-minute rate-limit window
const OTP_MAX_REQUESTS_PER_PHONE = 3;
const OTP_MAX_REQUESTS_PER_IP = 10;
const OTP_MAX_VERIFY_ATTEMPTS = 5;

const SANDBOX_PHONE = '+15551234567';
const SANDBOX_OTP = '123456';

let redisClient = null;

// Check if running in non-production sandbox/development mode (strictly disabled in production)
function isSandboxMode() {
  if (getAppEnvironment() === 'production') {
    return false;
  }
  const explicitEnv = (process.env.ENV || process.env.env || process.env.VERCEL_ENV || '')
    .trim()
    .toLowerCase();
  const nodeEnv = (process.env.NODE_ENV || 'development').trim().toLowerCase();
  const plaidEnv = (process.env.PLAID_ENV || 'sandbox').trim().toLowerCase();
  return (
    explicitEnv === 'development' ||
    explicitEnv === 'dev' ||
    explicitEnv === 'preview' ||
    nodeEnv === 'development' ||
    plaidEnv === 'sandbox' ||
    plaidEnv === 'development'
  );
}

// Generate random 6-digit OTP code
function generateCode() {
  return crypto.randomInt(100000, 1000000).toString();
}

// Generate random opaque token for pending phone-verified signup sessions
function generateSignupToken() {
  return crypto.randomBytes(32).toString('hex');
}

// Build Redis key for a phone number or email address: otp:{identifier} or otp:{scope}:{identifier}
function getOtpKey(identifier, scope = null) {
  if (scope) {
    return `${OTP_PREFIX}${scope}:${identifier}`;
  }
  return OTP_PREFIX + identifier;
}

// Build Redis key for failed OTP verification attempt tracking
function getOtpAttemptsKey(identifier, scope = null) {
  if (scope) {
    return `${OTP_ATTEMPTS_PREFIX}${scope}:${identifier}`;
  }
  return OTP_ATTEMPTS_PREFIX + identifier;
}

// Build Redis key for per-phone OTP request rate limiting
function getPhoneRateLimitKey(phone) {
  return OTP_PHONE_RATE_LIMIT_PREFIX + phone;
}

// Build Redis key for per-IP OTP request rate limiting
function getIpRateLimitKey(ip) {
  return OTP_IP_RATE_LIMIT_PREFIX + ip;
}

// Compare strings in constant time so attackers can't guess digits by response timing
function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

// Build Redis key for a pending signup session: signup:{token}
function getSignupKey(token) {
  return SIGNUP_PREFIX + token;
}

// Get or connect to Redis client
async function getClient() {
  if (redisClient) {
    return redisClient;
  }

  const url = process.env.REDIS_URL || 'redis://localhost:6379';
  const client = createClient({ url });

  client.on('error', (err) => {
    console.error('Redis error:', err.message);
  });

  await client.connect();
  redisClient = client;
  return redisClient;
}

// Allow overriding Redis client in tests
function setClient(customClient) {
  redisClient = customClient;
}

// SET code in Redis with automatic expiration (otp:{identifier} TTL) and reset failed verify attempts
async function saveOtp(identifier, code, ttlSeconds = DEFAULT_TTL_SECONDS, scope = null) {
  const client = await getClient();
  const key = getOtpKey(identifier, scope);
  await client.set(key, code, { EX: ttlSeconds });
  await client.del(getOtpAttemptsKey(identifier, scope));
}

// GET stored OTP code for an identifier from Redis
async function getOtp(identifier, scope = null) {
  const client = await getClient();
  const key = getOtpKey(identifier, scope);
  return await client.get(key);
}

// Read and delete in one atomic step so parallel requests cannot reuse the same OTP
async function consumeOtpAtomically(identifier, scope = null): Promise<string | null> {
  const client = await getClient();
  const key = getOtpKey(identifier, scope);
  if (typeof client.getDel === 'function') {
    return await client.getDel(key);
  }
  const value = await client.get(key);
  if (value !== null) {
    await client.del(key);
  }
  return value;
}

// DEL OTP code for an identifier from Redis
async function deleteOtp(identifier, scope = null) {
  const client = await getClient();
  const key = getOtpKey(identifier, scope);
  await client.del(key);
}

// Increment a Redis counter with a fixed-window TTL (uses atomic INCR + EXPIRE when available)
async function incrementCounter(
  key: string,
  windowSeconds: number
): Promise<{ count: number; retryAfterSeconds: number }> {
  const client = await getClient();
  let count: number;

  if (typeof client.incr === 'function') {
    count = Number(await client.incr(key));
    if (count === 1 && typeof client.expire === 'function') {
      await client.expire(key, windowSeconds);
    }
  } else {
    const existing = await client.get(key);
    count = (existing ? Number.parseInt(existing, 10) || 0 : 0) + 1;
    await client.set(key, String(count), { EX: windowSeconds });
  }

  let retryAfterSeconds = windowSeconds;
  if (typeof client.ttl === 'function') {
    const remaining = Number(await client.ttl(key));
    if (Number.isFinite(remaining) && remaining > 0) {
      retryAfterSeconds = remaining;
    }
  }

  return { count, retryAfterSeconds };
}

// Enforce Redis per-IP and per-phone rate limits on OTP send requests
async function checkOtpRequestRateLimit(
  phone?: string | null,
  ip?: string | null
): Promise<ServiceResult | null> {
  const normalizedIp = typeof ip === 'string' ? ip.trim() : '';
  if (normalizedIp) {
    const ipKey = getIpRateLimitKey(normalizedIp);
    const { count, retryAfterSeconds } = await incrementCounter(
      ipKey,
      OTP_RATE_LIMIT_WINDOW_SECONDS
    );
    if (count > OTP_MAX_REQUESTS_PER_IP) {
      return {
        error: 'Too many verification code requests from this IP address. Please try again later.',
        status: 429,
        retryAfterSeconds,
      };
    }
  }

  if (phone) {
    const phoneKey = getPhoneRateLimitKey(phone);
    const { count, retryAfterSeconds } = await incrementCounter(
      phoneKey,
      OTP_RATE_LIMIT_WINDOW_SECONDS
    );
    if (count > OTP_MAX_REQUESTS_PER_PHONE) {
      return {
        error: 'Too many verification code requests for this phone number. Please try again later.',
        status: 429,
        retryAfterSeconds,
      };
    }
  }

  return null;
}

// Verify OTP with max-attempts enforcement, constant-time comparison, and atomic GETDEL consumption
async function verifyAndConsumeOtp(
  identifier: string,
  code: string,
  scope: string | null = null
): Promise<ServiceResult> {
  const client = await getClient();
  const attemptsKey = getOtpAttemptsKey(identifier, scope);

  const existingAttemptsRaw = await client.get(attemptsKey);
  const existingAttempts = existingAttemptsRaw ? Number.parseInt(existingAttemptsRaw, 10) || 0 : 0;
  if (existingAttempts >= OTP_MAX_VERIFY_ATTEMPTS) {
    await deleteOtp(identifier, scope);
    return {
      error: 'Too many failed verification attempts. Please request a new code.',
      status: 429,
    };
  }

  if (isSandboxMode() && constantTimeEquals(code, SANDBOX_OTP)) {
    await client.del(attemptsKey);
    return { ok: true };
  }

  const storedCode = await getOtp(identifier, scope);
  if (storedCode && constantTimeEquals(storedCode, code)) {
    const consumedCode = await consumeOtpAtomically(identifier, scope);
    if (consumedCode && constantTimeEquals(consumedCode, code)) {
      await client.del(attemptsKey);
      return { ok: true };
    }
  }

  const { count } = await incrementCounter(attemptsKey, DEFAULT_TTL_SECONDS);
  if (count >= OTP_MAX_VERIFY_ATTEMPTS) {
    await deleteOtp(identifier, scope);
    return {
      error: 'Too many failed verification attempts. Please request a new code.',
      status: 429,
    };
  }

  return { error: 'Invalid or expired OTP', status: 401 };
}

// Store a short-lived pending signup token proving phone OTP ownership
async function createPendingSignup(phone, ttlSeconds = SIGNUP_TTL_SECONDS) {
  const token = generateSignupToken();
  const client = await getClient();
  await client.set(getSignupKey(token), JSON.stringify({ phone }), { EX: ttlSeconds });
  return token;
}

// Retrieve pending signup data from Redis by token
async function getPendingSignup(token) {
  if (!token || typeof token !== 'string') {
    return null;
  }
  const client = await getClient();
  const raw = await client.get(getSignupKey(token.trim()));
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && parsed.phone ? parsed : null;
  } catch {
    return null;
  }
}

// Update a pending signup payload in Redis (e.g., after email OTP verification)
async function updatePendingSignup(token, payload, ttlSeconds = SIGNUP_TTL_SECONDS) {
  if (!token || typeof token !== 'string') {
    return;
  }
  const client = await getClient();
  await client.set(getSignupKey(token.trim()), JSON.stringify(payload), { EX: ttlSeconds });
}

// Delete a pending signup token from Redis
async function deletePendingSignup(token) {
  if (!token || typeof token !== 'string') {
    return;
  }
  const client = await getClient();
  await client.del(getSignupKey(token.trim()));
}

// Extract and validate a US (+1) phone number
function parsePhoneInput(input): ServiceResult {
  const rawPhone = typeof input === 'string' ? input : input?.phone || '';
  const phone = db.User.normalizePhone(rawPhone);
  if (!db.User.isValidPhone(phone)) {
    return { error: 'Valid US (+1) phone number required', status: 400 };
  }
  return { phone };
}

// Extract and validate an email address
function parseEmailInput(input): ServiceResult {
  const rawEmail = typeof input === 'string' ? input : input?.email || '';
  const email = db.User.normalizeEmail(rawEmail);
  if (!db.User.isValidEmail(email)) {
    return { error: 'Valid email address required', status: 400 };
  }
  return { email };
}

// Send phone OTP via Twilio Verify in production, or local Redis + customSmsSender in unit tests
async function sendPhoneOtp(phone: string, scope = '') {
  if (smsService.hasCustomSmsSender()) {
    const code = generateCode();
    await saveOtp(phone, code, DEFAULT_TTL_SECONDS, scope);
    await smsService.sendOtpSms(phone, code);
    return;
  }

  await smsService.sendVerificationSms(phone);
}

// Verify phone OTP via Twilio Verify in production, or Redis/sandbox in lower/test environments
async function verifyPhoneOtpCode(phone: string, code: string, scope = ''): Promise<ServiceResult> {
  if (!isSandboxMode() && !smsService.hasCustomSmsSender()) {
    return await smsService.checkVerificationSms(phone, code);
  }
  return await verifyAndConsumeOtp(phone, code, scope);
}

// Send email OTP via Twilio Verify in production, falling back to SMTP + Redis on failure
async function sendEmailOtp(email: string, scope = '') {
  if (!emailService.hasCustomTransporter()) {
    try {
      await smsService.sendVerificationEmail(email);
      await deleteOtp(email, scope);
      return;
    } catch (err: any) {
      logger.warn('twilio_verify_email_failed_falling_back_to_smtp', {
        error: err?.message || String(err),
        scope: scope || 'default',
      });
    }
  }

  const code = generateCode();
  await saveOtp(email, code, DEFAULT_TTL_SECONDS, scope);
  await emailService.sendOtpEmail(email, code);
}

// Verify email OTP against Redis fallback/sandbox first, otherwise Twilio Verify
async function verifyEmailOtpCode(email: string, code: string, scope = ''): Promise<ServiceResult> {
  if (isSandboxMode() || emailService.hasCustomTransporter()) {
    return await verifyAndConsumeOtp(email, code, scope);
  }

  const fallbackOtp = await getOtp(email, scope);
  if (fallbackOtp !== null) {
    return await verifyAndConsumeOtp(email, code, scope);
  }

  return await smsService.checkVerificationEmail(email, code);
}

// Request login/signup OTP via Phone SMS (Twilio Verify)
async function requestOtp(input, options: { ip?: string } = {}): Promise<ServiceResult> {
  const parsed = parsePhoneInput(input);
  if (parsed.error) {
    return parsed;
  }

  const rateLimitError = await checkOtpRequestRateLimit(parsed.phone, options?.ip);
  if (rateLimitError) {
    return rateLimitError;
  }

  // In sandbox/lower environments, use dummy code without sending real SMS
  if (isSandboxMode()) {
    return { ok: true, message: 'OTP sent (sandbox: use 123456)' };
  }

  await sendPhoneOtp(parsed.phone);

  return { ok: true, message: 'OTP sent' };
}

// Verify login/signup phone OTP:
// - If an account exists for this phone number, issue a session and return requiresSignup: false.
// - If no account exists yet, issue a pending signup token and return requiresSignup: true.
async function verifyOtp(input, rawCode): Promise<ServiceResult> {
  const parsed = parsePhoneInput(input);
  if (parsed.error) {
    return parsed;
  }

  const code = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!code) {
    return { error: 'OTP required', status: 400 };
  }

  const verification = await verifyPhoneOtpCode(parsed.phone, code);
  if (verification.error) {
    return verification;
  }

  const existingUser = await db.User.findOne({ where: { phone: parsed.phone } });
  if (existingUser) {
    const sessionData = await sessionService.issueSessionForUser(existingUser);
    return {
      ok: true,
      requiresSignup: false,
      ...sessionData,
    };
  }

  // No account exists for this phone number yet; require signup with name + verified email
  const signupToken = await createPendingSignup(parsed.phone);
  return {
    ok: true,
    requiresSignup: true,
    phone: parsed.phone,
    signupToken,
  };
}

// Ensure neither phone nor email is already taken by an existing user
async function ensureSignupContactsAvailable(
  phone: string,
  email: string | null,
  signupToken: string
): Promise<ServiceResult | null> {
  const existingPhoneUser = await db.User.findOne({ where: { phone } });
  if (existingPhoneUser) {
    await deletePendingSignup(signupToken);
    return { error: 'An account already exists for this phone number', status: 409 };
  }

  if (email) {
    const existingEmailUser = await db.User.findOne({ where: { email } });
    if (existingEmailUser) {
      return { error: 'Email address is already associated with another account', status: 409 };
    }
  }

  return null;
}

// Request a 6-digit email OTP during new-account signup to confirm ownership of the email address
async function requestSignupEmailOtp(signupToken, emailInput): Promise<ServiceResult> {
  const pending = await getPendingSignup(signupToken);
  if (!pending) {
    return {
      error: 'Signup session expired. Please verify your phone number again.',
      status: 401,
    };
  }

  const parsed = parseEmailInput(emailInput);
  if (parsed.error) {
    return parsed;
  }

  const conflict = await ensureSignupContactsAvailable(pending.phone, parsed.email, signupToken);
  if (conflict) {
    return conflict;
  }

  if (isSandboxMode()) {
    return { ok: true, message: 'Verification code sent (sandbox: use 123456)' };
  }

  await sendEmailOtp(parsed.email, 'signup');

  return { ok: true, message: 'Verification code sent' };
}

// Verify email OTP during signup and mark the pending signup ready for passkey creation
async function verifySignupEmailOtp({
  signupToken,
  firstName,
  lastName,
  email,
  code: rawCode,
}): Promise<ServiceResult> {
  const pending = await getPendingSignup(signupToken);
  if (!pending) {
    return {
      error: 'Signup session expired. Please verify your phone number again.',
      status: 401,
    };
  }

  const cleanFirstName = db.User.normalizeName(firstName);
  if (!db.User.isValidName(cleanFirstName)) {
    return { error: 'First name is required', status: 400 };
  }

  const cleanLastName = db.User.normalizeName(lastName);
  if (!db.User.isValidName(cleanLastName)) {
    return { error: 'Last name is required', status: 400 };
  }

  const parsedEmail = parseEmailInput(email);
  if (parsedEmail.error) {
    return parsedEmail;
  }

  const code = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!code) {
    return { error: 'OTP required', status: 400 };
  }

  const conflict = await ensureSignupContactsAvailable(
    pending.phone,
    parsedEmail.email,
    signupToken
  );
  if (conflict) {
    return conflict;
  }

  const verification = await verifyEmailOtpCode(parsedEmail.email, code, 'signup');
  if (verification.error) {
    return verification;
  }

  const updatedPending = {
    phone: pending.phone,
    firstName: cleanFirstName,
    lastName: cleanLastName,
    email: parsedEmail.email,
    emailVerified: true,
    pendingUserId: pending.pendingUserId || crypto.randomUUID(),
  };

  await updatePendingSignup(signupToken, updatedPending);

  return {
    ok: true,
    emailVerified: true,
    phone: updatedPending.phone,
    email: updatedPending.email,
  };
}

// Complete signup: verify passkey (required unless skipPasskey: true after an error), create the
// User record in PostgreSQL, and issue a 1-hour Redis session.
async function completeSignup({
  signupToken,
  firstName,
  lastName,
  email,
  code: rawCode,
  passkeyCredential,
  skipPasskey = false,
}: {
  signupToken?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  code?: string;
  passkeyCredential?: any;
  skipPasskey?: boolean;
}): Promise<ServiceResult> {
  const pending = await getPendingSignup(signupToken);
  if (!pending) {
    return {
      error: 'Signup session expired. Please verify your phone number again.',
      status: 401,
    };
  }

  let cleanFirstName;
  let cleanLastName;
  let verifiedEmail;

  if (pending.emailVerified && pending.firstName && pending.lastName && pending.email) {
    cleanFirstName = pending.firstName;
    cleanLastName = pending.lastName;
    verifiedEmail = pending.email;
  } else {
    cleanFirstName = db.User.normalizeName(firstName);
    if (!db.User.isValidName(cleanFirstName)) {
      return { error: 'First name is required', status: 400 };
    }

    cleanLastName = db.User.normalizeName(lastName);
    if (!db.User.isValidName(cleanLastName)) {
      return { error: 'Last name is required', status: 400 };
    }

    const parsedEmail = parseEmailInput(email);
    if (parsedEmail.error) {
      return parsedEmail;
    }
    verifiedEmail = parsedEmail.email;

    const code = typeof rawCode === 'string' ? rawCode.trim() : '';
    if (!code) {
      return { error: 'OTP required', status: 400 };
    }

    const verification = await verifyEmailOtpCode(verifiedEmail, code, 'signup');
    if (verification.error) {
      return verification;
    }
  }

  const conflict = await ensureSignupContactsAvailable(pending.phone, verifiedEmail, signupToken);
  if (conflict) {
    return conflict;
  }

  // Passkey creation is required for signup unless the user explicitly skipped after an error
  let passkeyFields = {
    passkeyCredentialId: null,
    passkeyPublicKey: null,
    passkeyAlgorithm: null,
    passkeyCounter: 0,
    passkeyTransports: null,
    passkeyCreatedAt: null,
  };

  if (passkeyCredential) {
    const passkeyVerification = await passkeyService.verifySignupRegistration(
      signupToken,
      passkeyCredential
    );
    if (passkeyVerification.error) {
      return passkeyVerification;
    }
    passkeyFields = passkeyVerification.passkey;
  } else if (skipPasskey !== true) {
    return { error: 'Passkey creation is required to complete signup', status: 400 };
  }

  // Create the new user in PostgreSQL (password column remains null until password login is implemented)
  const user = await db.User.create({
    firstName: cleanFirstName,
    lastName: cleanLastName,
    phone: pending.phone,
    email: verifiedEmail,
    password: null, // TODO: Hash and store password here if switching to username/password signup
    ...passkeyFields,
  });

  await deletePendingSignup(signupToken);

  const sessionData = await sessionService.issueSessionForUser(user);
  return {
    ok: true,
    ...sessionData,
  };
}

// Resolve whether a profile contact change targets an email address or a phone number
function parseContactChangeInput(input): ServiceResult {
  if (typeof input === 'string') {
    const parsed = parseEmailInput(input);
    return parsed.error ? parsed : { type: 'email', value: parsed.email };
  }

  const explicitType = typeof input?.type === 'string' ? input.type.trim().toLowerCase() : '';
  if (explicitType === 'phone' || (!explicitType && input?.phone && !input?.email)) {
    const parsed = parsePhoneInput(input?.phone);
    return parsed.error ? parsed : { type: 'phone', value: parsed.phone };
  }

  if (explicitType === 'email' || (!explicitType && input?.email)) {
    const parsed = parseEmailInput(input?.email);
    return parsed.error ? parsed : { type: 'email', value: parsed.email };
  }

  return { error: 'Valid email address or phone number required', status: 400 };
}

// Check that a new email or phone differs from the user's current value and isn't taken
async function validateContactChangeTarget(
  user: any,
  type: 'email' | 'phone',
  value: string
): Promise<ServiceResult | null> {
  if (type === 'email') {
    if (user.email === value) {
      return { error: 'New email address must be different from your current email', status: 400 };
    }
    const existing = await db.User.findOne({ where: { email: value } });
    if (existing && existing.id !== user.id) {
      return { error: 'Email address is already associated with another account', status: 409 };
    }
    return null;
  }

  if (user.phone === value) {
    return {
      error: 'New phone number must be different from your current phone number',
      status: 400,
    };
  }
  const existing = await db.User.findOne({ where: { phone: value } });
  if (existing && existing.id !== user.id) {
    return { error: 'Phone number is already associated with another account', status: 409 };
  }
  return null;
}

// Request OTP to verify a new email address or phone number before updating a logged-in user's profile
async function requestContactOtp(
  userId,
  input,
  options: { ip?: string } = {}
): Promise<ServiceResult> {
  if (!userId) {
    return { error: 'Not authenticated', status: 401 };
  }

  const parsed = parseContactChangeInput(input);
  if (parsed.error) {
    return parsed;
  }

  const user = await db.User.findByPk(userId);
  if (!user) {
    return { error: 'User not found', status: 404 };
  }

  const validationError = await validateContactChangeTarget(user, parsed.type, parsed.value);
  if (validationError) {
    return validationError;
  }

  const phoneForRateLimit = parsed.type === 'phone' ? parsed.value : null;
  const rateLimitError = await checkOtpRequestRateLimit(phoneForRateLimit, options?.ip);
  if (rateLimitError) {
    return rateLimitError;
  }

  if (isSandboxMode()) {
    return { ok: true, message: 'Verification code sent (sandbox: use 123456)' };
  }

  if (parsed.type === 'email') {
    await sendEmailOtp(parsed.value, `contact:${userId}`);
  } else {
    await sendPhoneOtp(parsed.value, `contact:${userId}`);
  }

  return { ok: true, message: 'Verification code sent' };
}

// Verify OTP and update the logged-in user's email address or phone number in PostgreSQL
async function verifyContactOtp(userId, input, rawCode): Promise<ServiceResult> {
  if (!userId) {
    return { error: 'Not authenticated', status: 401 };
  }

  const parsed = parseContactChangeInput(input);
  if (parsed.error) {
    return parsed;
  }

  const code = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!code) {
    return { error: 'OTP required', status: 400 };
  }

  const user = await db.User.findByPk(userId);
  if (!user) {
    return { error: 'User not found', status: 404 };
  }

  const validationError = await validateContactChangeTarget(user, parsed.type, parsed.value);
  if (validationError) {
    return validationError;
  }

  const scope = `contact:${userId}`;
  const verification =
    parsed.type === 'phone'
      ? await verifyPhoneOtpCode(parsed.value, code, scope)
      : await verifyEmailOtpCode(parsed.value, code, scope);
  if (verification.error) {
    return verification;
  }

  if (parsed.type === 'email') {
    await user.update({ email: parsed.value });
  } else {
    await user.update({ phone: parsed.value });
  }

  return {
    ok: true,
    user: db.User.toPublicUser(user),
  };
}

export = {
  DEFAULT_TTL_SECONDS,
  SIGNUP_TTL_SECONDS,
  OTP_RATE_LIMIT_WINDOW_SECONDS,
  OTP_MAX_REQUESTS_PER_PHONE,
  OTP_MAX_REQUESTS_PER_IP,
  OTP_MAX_VERIFY_ATTEMPTS,
  SANDBOX_PHONE,
  SANDBOX_OTP,
  isSandboxMode,
  generateCode,
  generateSignupToken,
  getOtpKey,
  getOtpAttemptsKey,
  getPhoneRateLimitKey,
  getIpRateLimitKey,
  getSignupKey,
  getClient,
  setClient,
  saveOtp,
  getOtp,
  consumeOtpAtomically,
  deleteOtp,
  createPendingSignup,
  getPendingSignup,
  updatePendingSignup,
  deletePendingSignup,
  requestOtp,
  verifyOtp,
  requestSignupEmailOtp,
  verifySignupEmailOtp,
  completeSignup,
  requestContactOtp,
  verifyContactOtp,
};
