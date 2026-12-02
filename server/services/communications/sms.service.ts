let customSmsSender = null;

// ============================================================================
// SMS SERVICE (TWILIO VERIFY v2 REST API)
// Sends and verifies 6-digit OTP codes via Twilio Verify's managed sender pool.
// ============================================================================

function getTwilioCredentials() {
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim();

  if (!accountSid || !authToken) {
    throw new Error(
      'Twilio configuration is missing (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN required)'
    );
  }

  return { accountSid, authToken };
}

function getVerifyServiceSid() {
  const serviceSid = process.env.TWILIO_VERIFY_SERVICE_SID?.trim();
  if (!serviceSid) {
    throw new Error('Twilio configuration is missing (TWILIO_VERIFY_SERVICE_SID required)');
  }
  return serviceSid;
}

async function postTwilioForm(url: string, params: Record<string, string>) {
  const { accountSid, authToken } = getTwilioCredentials();
  const authHeader = `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params),
  });

  const rawText = await response.text();
  let payload: Record<string, any> | null = null;
  try {
    payload = rawText ? JSON.parse(rawText) : null;
  } catch {
    payload = null;
  }

  return { response, rawText, payload };
}

function buildTwilioHttpError(
  prefix: string,
  response: Response,
  rawText: string,
  payload: Record<string, any> | null
) {
  const twilioMessage = payload?.message || rawText || response.statusText;
  const twilioCode = payload?.code ? ` (code ${payload.code})` : '';
  const err: Error & { statusCode?: number; twilioCode?: number } = new Error(
    `${prefix} (${response.status}${twilioCode}): ${twilioMessage}`
  );
  err.statusCode = 502;
  if (payload?.code) {
    err.twilioCode = payload.code;
  }
  return err;
}

// Allow overriding SMS sender in tests
function setSmsSender(sender) {
  customSmsSender = sender;
}

function hasCustomSmsSender() {
  return Boolean(customSmsSender);
}

// Resolve origin domain for WebOTP origin-bound SMS format (`@<domain> #<code>`)
function getWebOtpDomain() {
  if (process.env.WEBAUTHN_RP_ID && process.env.WEBAUTHN_RP_ID.trim()) {
    return process.env.WEBAUTHN_RP_ID.trim();
  }
  const rawOrigin = (
    process.env.WEBAUTHN_ORIGIN ||
    process.env.CORS_ORIGIN ||
    'http://localhost:4200'
  )
    .split(',')[0]
    .trim();
  try {
    return new URL(rawOrigin).hostname;
  } catch {
    return 'localhost';
  }
}

// Send an OTP via Twilio Verify v2 (managed sender pool for SMS or Email)
async function sendVerification(to: string, channel: 'sms' | 'email') {
  if (!to) {
    throw new Error(
      `Recipient ${channel === 'email' ? 'email address' : 'phone number'} is required`
    );
  }

  const serviceSid = getVerifyServiceSid();
  const url = `https://verify.twilio.com/v2/Services/${encodeURIComponent(serviceSid)}/Verifications`;
  const { response, rawText, payload } = await postTwilioForm(url, {
    To: to,
    Channel: channel,
  });

  if (!response.ok) {
    throw buildTwilioHttpError(
      `Twilio Verify (${channel}) start failed`,
      response,
      rawText,
      payload
    );
  }

  return payload;
}

// Send an SMS OTP via Twilio Verify v2 (managed sender pool; no A2P 10DLC required)
async function sendVerificationSms(toPhone: string) {
  return await sendVerification(toPhone, 'sms');
}

// Send an Email OTP via Twilio Verify v2
async function sendVerificationEmail(toEmail: string) {
  return await sendVerification(toEmail, 'email');
}

// Check a 6-digit OTP (SMS or Email) via Twilio Verify v2
async function checkVerification(
  to: string,
  code: string
): Promise<{ ok?: boolean; error?: string; status?: number }> {
  if (!to || !code) {
    return { error: 'OTP required', status: 400 };
  }

  const serviceSid = getVerifyServiceSid();
  const url = `https://verify.twilio.com/v2/Services/${encodeURIComponent(serviceSid)}/VerificationCheck`;
  const { response, rawText, payload } = await postTwilioForm(url, {
    To: to,
    Code: code,
  });

  if (response.status === 404) {
    return { error: 'Invalid or expired OTP', status: 401 };
  }

  if (response.status === 429) {
    return {
      error: 'Too many failed verification attempts. Please request a new code.',
      status: 429,
    };
  }

  if (!response.ok) {
    throw buildTwilioHttpError('Twilio Verify check failed', response, rawText, payload);
  }

  if (payload?.status === 'approved') {
    return { ok: true };
  }

  return { error: 'Invalid or expired OTP', status: 401 };
}

// Check a 6-digit SMS OTP via Twilio Verify v2
async function checkVerificationSms(
  toPhone: string,
  code: string
): Promise<{ ok?: boolean; error?: string; status?: number }> {
  return await checkVerification(toPhone, code);
}

// Check a 6-digit Email OTP via Twilio Verify v2
async function checkVerificationEmail(
  toEmail: string,
  code: string
): Promise<{ ok?: boolean; error?: string; status?: number }> {
  return await checkVerification(toEmail, code);
}

// Legacy/test helper for customSmsSender overrides in unit tests
async function sendOtpSms(toPhone, code) {
  const configuredFromPhone = process.env.TWILIO_PHONE_NUMBER?.trim();
  const domain = getWebOtpDomain();
  const body = `Your Budget App verification code is ${code}. It expires in 5 minutes.\n\n@${domain} #${code}`;

  if (customSmsSender && typeof customSmsSender.sendSms === 'function') {
    return await customSmsSender.sendSms({
      from: configuredFromPhone || '+15005550006',
      to: toPhone,
      body,
    });
  }

  return await sendVerificationSms(toPhone);
}

export = {
  setSmsSender,
  hasCustomSmsSender,
  sendVerificationSms,
  sendVerificationEmail,
  checkVerificationSms,
  checkVerificationEmail,
  sendOtpSms,
};
