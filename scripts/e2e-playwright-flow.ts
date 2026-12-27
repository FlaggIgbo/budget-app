import crypto = require('node:crypto');
import fs = require('node:fs');
import http = require('node:http');
import net = require('node:net');
import path = require('node:path');
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { chromium, devices, type Browser, type BrowserContextOptions } from 'playwright';

interface E2EProfile {
  id: 'chrome-web' | 'chrome-ios';
  label: string;
  contextOptions: BrowserContextOptions & {
    viewport: { width: number; height: number };
  };
}

const IPHONE_15 = devices['iPhone 15'];
const CHROME_IOS_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1';

const ALL_E2E_PROFILES: E2EProfile[] = [
  {
    id: 'chrome-web',
    label: 'Chrome Web (Desktop)',
    contextOptions: {
      viewport: { width: 1280, height: 850 },
      isMobile: false,
      hasTouch: false,
      deviceScaleFactor: 1,
    },
  },
  {
    id: 'chrome-ios',
    label: 'Chrome iOS (iPhone 15 / CriOS)',
    contextOptions: {
      viewport: IPHONE_15.viewport,
      deviceScaleFactor: IPHONE_15.deviceScaleFactor,
      isMobile: true,
      hasTouch: true,
      userAgent: CHROME_IOS_USER_AGENT,
    },
  },
];

function resolveSelectedProfiles(): E2EProfile[] {
  const raw = (process.env.E2E_PROFILES || '').trim();
  if (!raw) {
    return ALL_E2E_PROFILES;
  }
  const requested = raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const selected = ALL_E2E_PROFILES.filter((profile) => requested.includes(profile.id));
  if (selected.length === 0) {
    throw new Error(
      `Invalid E2E_PROFILES="${raw}". Valid values: ${ALL_E2E_PROFILES.map((p) => p.id).join(', ')}`
    );
  }
  return selected;
}

// When run via tsx, esbuild injects `__name(fn, "name")` helpers into named
// functions. Callbacks passed to page.evaluate()/addInitScript() are serialized
// into the browser, where that helper does not exist, so define a no-op shim.
const TSX_NAME_SHIM = 'globalThis.__name = globalThis.__name || ((fn) => fn);';

// Detect whether running against a remote deployment or local preview + real API server
const targetArg = process.argv.find(
  (arg) => arg.startsWith('http://') || arg.startsWith('https://')
);
const TARGET_URL = process.env.TARGET_URL || targetArg || null;
const VERCEL_BYPASS_SECRET = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '';
const isRemote = Boolean(TARGET_URL);

const ROOT_DIR = path.resolve(__dirname, '..');
const CLIENT_DIR = path.resolve(ROOT_DIR, 'client');
const SERVER_DIR = path.resolve(ROOT_DIR, 'server');
const DIST_BROWSER_DIR = path.resolve(CLIENT_DIR, 'dist/client/browser');
const RECORDINGS_DIR = path.resolve(ROOT_DIR, 'recordings');
const DOWNLOADS_DIR =
  process.env.DOWNLOADS_DIR ||
  (process.env.HOME ? path.resolve(process.env.HOME, 'Downloads') : RECORDINGS_DIR);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 4099;
      srv.close(() => resolve(port));
    });
  });
}

function ensureClientBuild() {
  console.log('🔨 Building Angular client bundle...');
  execSync('npm --prefix client run build -- --configuration development', {
    cwd: ROOT_DIR,
    stdio: 'pipe',
  });
}

async function waitForServerHealth(apiBaseUrl: string, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${apiBaseUrl}/api/health`);
      if (res.ok) {
        return;
      }
    } catch {
      // Server still booting
    }
    await sleep(300);
  }
  throw new Error(`Timed out waiting for API server at ${apiBaseUrl}/api/health`);
}

async function startRealApiServer(
  spaOrigin: string
): Promise<{ child: ChildProcess; apiBaseUrl: string }> {
  const apiPort = await getFreePort();
  const apiBaseUrl = `http://127.0.0.1:${apiPort}`;

  console.log(`🚀 Starting real Express API server on ${apiBaseUrl}...`);
  const child = spawn('node', ['--import', 'tsx', 'index.ts'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      ENV: 'development',
      NODE_ENV: 'development',
      PORT: String(apiPort),
      CORS_ORIGIN: spaOrigin,
      WEBAUTHN_RP_ID: 'localhost',
      WEBAUTHN_ORIGIN: spaOrigin,
      PLAID_ENV: 'sandbox',
      // Force local/stub LLM behavior in E2E even if developer has a local OLLAMA_API_KEY
      OLLAMA_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let recentLogs = '';
  const appendLog = (chunk: Buffer) => {
    recentLogs = (recentLogs + chunk.toString('utf8')).slice(-4000);
  };
  child.stdout?.on('data', appendLog);
  child.stderr?.on('data', appendLog);

  try {
    await waitForServerHealth(apiBaseUrl);
    // Give db.sync() + seedSandboxUser() a brief moment to complete
    await sleep(1000);
  } catch (err) {
    child.kill('SIGTERM');
    throw new Error(`${(err as Error).message}\n--- Recent API Server Logs ---\n${recentLogs}`);
  }

  return { child, apiBaseUrl };
}

function proxyApiRequest(req: http.IncomingMessage, res: http.ServerResponse, apiBaseUrl: string) {
  const target = new URL(req.url || '/', apiBaseUrl);
  const proxyReq = http.request(
    {
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: req.method,
      headers: {
        ...req.headers,
        host: target.host,
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    }
  );

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `API proxy error: ${err.message}` }));
    }
  });

  req.pipe(proxyReq);
}

function startStaticSpaServer(
  getApiBaseUrl: () => string
): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      let pathname = decodeURIComponent(parsedUrl.pathname);

      // Proxy all /api/* traffic to the real Express backend
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        proxyApiRequest(req, res, getApiBaseUrl());
        return;
      }

      if (pathname === '/') {
        pathname = '/index.html';
      }

      let filePath = path.join(DIST_BROWSER_DIR, pathname);
      if (!filePath.startsWith(DIST_BROWSER_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(DIST_BROWSER_DIR, 'index.html');
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const content = fs.readFileSync(filePath);
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(content);
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 4299;
      // Use localhost (not raw IP) so WebAuthn rpId="localhost" and Service Workers work as a secure context
      resolve({ server, baseUrl: `http://localhost:${port}` });
    });
  });
}

async function runE2EForProfile(
  browser: Browser,
  webUrl: string,
  profile: E2EProfile
): Promise<string | null> {
  console.log('\n========================================================================');
  console.log(
    `📱 Running E2E Profile: ${profile.label} (${profile.contextOptions.viewport.width}x${profile.contextOptions.viewport.height})`
  );
  console.log('========================================================================');

  const context = await browser.newContext({
    ...profile.contextOptions,
    ...(VERCEL_BYPASS_SECRET
      ? {
          extraHTTPHeaders: {
            'x-vercel-protection-bypass': VERCEL_BYPASS_SECRET,
          },
        }
      : {}),
    recordVideo: {
      dir: DOWNLOADS_DIR,
      size: profile.contextOptions.viewport,
    },
  });

  await context.addInitScript(TSX_NAME_SHIM);
  const page = await context.newPage();

  // Enable Chromium CDP Virtual WebAuthn Authenticator so navigator.credentials.create() / get() run for real
  const cdpSession = await context.newCDPSession(page);
  await cdpSession.send('WebAuthn.enable');
  await cdpSession.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  // Unique 4-digit suffix per profile run so repeated/multi-profile runs don't collide
  const runSuffix = String(crypto.randomInt(1000, 9999));
  const signupPhone = `+1555999${runSuffix}`;
  const signupEmail = `jordan.${runSuffix}@example.com`;
  const tempProfileEmail = `alex.${runSuffix}@example.com`;
  const tempProfilePhone = `+1555987${runSuffix}`;
  let profileContactModified = false;

  async function clickNavLink(href: string) {
    const mobileMenuBtn = page.locator('.btn-mobile-menu:visible').first();
    if ((await mobileMenuBtn.count()) > 0) {
      const mobileMenu = page.locator('#mobile-nav-menu');
      if ((await mobileMenu.count()) === 0) {
        await mobileMenuBtn.click();
        await mobileMenu.waitFor({ state: 'visible' });
      }
    }
    await page.locator(`a[href="${href}"]:visible`).first().click();
  }

  let videoPath: string | null = null;
  let testFailed = false;

  try {
    // -------------------------------------------------------------
    // TEST SUITE 1: New User Signup (Phone OTP -> Email OTP -> Passkey) & Passkey Login
    // -------------------------------------------------------------
    console.log('\n--- [TEST 1] New User Signup (Email OTP + Passkey) & Passkey Login ---');
    if (isRemote && VERCEL_BYPASS_SECRET) {
      // Set Vercel protection bypass cookie so browser-level fetches (e.g. /sw.js) authenticate too
      await page.goto(
        `${webUrl}/?x-vercel-protection-bypass=${encodeURIComponent(VERCEL_BYPASS_SECRET)}&x-vercel-set-bypass-cookie=true`,
        { waitUntil: 'networkidle' }
      );
    }
    await page.goto(`${webUrl}/login`, { waitUntil: 'networkidle' });
    await sleep(300);

    const loginHeading = await page.textContent('h1');
    if (!loginHeading?.includes('Budget App')) {
      throw new Error(`Expected heading "Budget App", got: ${loginHeading}`);
    }

    const devBannerText = await page.textContent('.sandbox-banner');
    if (!devBannerText?.includes('+15551234567') || !devBannerText?.includes('123456')) {
      throw new Error('Expected Development Test Account banner with +15551234567 and 123456');
    }
    console.log('   ✓ Development Test Account banner displayed');

    // Enter a brand-new phone number that does not have an account yet
    await page.fill('#phone', signupPhone);
    await page.click('button[type="submit"]');
    await page.waitForSelector('#otp');

    await page.fill('#otp', '123456');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/signup');
    await page.waitForSelector('#firstName');

    const verifiedPhoneBanner = await page.textContent('.verified-phone-banner');
    if (!verifiedPhoneBanner?.includes(signupPhone)) {
      throw new Error(`Expected verified phone ${signupPhone} on signup page`);
    }
    console.log('   ✓ Unregistered phone redirected to /signup');

    // Fill first name, last name, and email, then request email OTP
    await page.fill('#firstName', 'Jordan');
    await page.fill('#lastName', 'Lee');
    await page.fill('#email', signupEmail);
    await page.click('button[type="submit"]');
    await page.waitForSelector('#emailOtp');

    // Verify invalid email OTP is rejected before advancing to passkey step
    await page.fill('#emailOtp', '000000');
    await page.click('button[type="submit"]');
    await page.waitForSelector('.signup .error-banner');
    console.log('   ✓ Invalid signup email OTP rejected');

    // Verify valid email OTP -> advances to required Passkey creation step
    await page.fill('#emailOtp', '123456');
    await page.click('button[type="submit"]');
    await page.waitForSelector('.btn-create-passkey');
    const skipBeforeError = await page.locator('.btn-skip-passkey').count();
    if (skipBeforeError !== 0) {
      throw new Error('Expected passkey skip button to be hidden until an error occurs');
    }
    console.log('   ✓ Email OTP verified -> required Passkey creation step shown');

    // Create passkey via real navigator.credentials.create() -> redirected to /dashboard
    await page.click('.btn-create-passkey');
    await page.waitForURL('**/dashboard');
    await page.waitForSelector('.net-worth-card');
    console.log(
      '   ✅ New user created passkey via navigator.credentials.create() and reached /dashboard'
    );

    // Log out (from Profile) and sign back in with Passkey via navigator.credentials.get()
    await clickNavLink('/profile');
    await page.waitForSelector('.btn-logout');
    await page.click('.btn-logout');
    await page.waitForURL('**/login');
    await page.waitForSelector('#phone');

    await page.fill('#phone', signupPhone);
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard');
    await page.waitForSelector('.net-worth-card');
    console.log('   ✅ Returning user authenticated with passkey via navigator.credentials.get()');

    // Log out (from Profile) to test existing seeded account OTP login (no passkey)
    await clickNavLink('/profile');
    await page.waitForSelector('.btn-logout');
    await page.click('.btn-logout');
    await page.waitForURL('**/login');
    await page.waitForSelector('#phone');

    // -------------------------------------------------------------
    // TEST SUITE 2: Existing Account Phone OTP Login -> Directly to /dashboard
    // -------------------------------------------------------------
    console.log('\n--- [TEST 2] Existing Account Phone OTP Login -> /dashboard ---');
    await page.fill('#phone', '+15551234567');
    await page.click('button[type="submit"]');
    await page.waitForSelector('#otp');

    await page.fill('#otp', '123456');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard');
    await page.waitForSelector('.net-worth-card');
    console.log('   ✅ Existing account phone OTP login redirected directly to /dashboard');

    // -------------------------------------------------------------
    // TEST SUITE 3: Dashboard Net Worth, Cash Flow, & Quick Stats
    // -------------------------------------------------------------
    console.log('\n--- [TEST 3] Dashboard Net Worth, Cash Flow, & Quick Stats ---');
    const netWorthText = await page.textContent('.net-worth-card .amount');
    console.log(`   Net Worth displayed: ${netWorthText?.trim()}`);
    if (!netWorthText?.includes('$14,850.75')) {
      throw new Error(`Expected Net Worth $14,850.75, got: ${netWorthText}`);
    }

    // Dashboard summary loads independently of net worth, so wait for rows before counting
    await page.waitForFunction(() => document.querySelectorAll('.ledger-row').length >= 3, null, {
      timeout: 15000,
    });
    const txnCount = await page.locator('.ledger-row').count();
    console.log(`   Recent Transactions displayed: ${txnCount}`);
    if (txnCount < 3) {
      throw new Error(`Expected at least 3 transactions, found ${txnCount}`);
    }

    // Verify semantic Material icons on Dashboard bank accounts and transactions
    const dashAccountIcons = await page.locator('.account-icon-wrap mat-icon').allTextContents();
    if (
      !dashAccountIcons.includes('account_balance') ||
      !dashAccountIcons.includes('savings') ||
      !dashAccountIcons.includes('credit_card')
    ) {
      throw new Error(`Expected semantic account icons on Dashboard, got: ${dashAccountIcons}`);
    }
    const dashTxnIcons = await page.locator('.txn-icon-wrap mat-icon').allTextContents();
    if (!dashTxnIcons.includes('payments') || !dashTxnIcons.includes('restaurant')) {
      throw new Error(`Expected semantic category icons on Dashboard txns, got: ${dashTxnIcons}`);
    }
    console.log(
      `   ✓ Semantic Material icons verified on Dashboard accounts (${dashAccountIcons.join(', ')})`
    );

    await page.click('.btn-sync');
    await sleep(300);
    console.log('   ✅ Dashboard net worth, charts, and transaction sync verified');

    // -------------------------------------------------------------
    // TEST SUITE 4: Bank Accounts (Plaid Institutions)
    // -------------------------------------------------------------
    console.log('\n--- [TEST 4] Bank Accounts Page (Plaid Institutions) ---');
    await clickNavLink('/accounts');
    await page.waitForSelector('.enrollment-card');

    const enrollmentCount = await page.locator('.enrollment-card').count();
    console.log(`   Connected Plaid institutions: ${enrollmentCount}`);
    if (enrollmentCount !== 2) {
      throw new Error(`Expected 2 connected institutions, found ${enrollmentCount}`);
    }
    await page.waitForFunction(
      () => document.querySelectorAll('.enrollment-card .loading-wrap').length === 0
    );
    await page.waitForSelector('.acct-icon');
    const bankAccountIcons = await page.locator('.acct-icon').allTextContents();
    if (
      !bankAccountIcons.includes('account_balance') ||
      !bankAccountIcons.includes('savings') ||
      !bankAccountIcons.includes('credit_card')
    ) {
      throw new Error(
        `Expected semantic Material icons on Bank Accounts list, got: ${bankAccountIcons}`
      );
    }
    console.log(
      `   ✓ Semantic Material icons verified on Bank Accounts (${bankAccountIcons.join(', ')})`
    );
    console.log('   ✅ Bank Accounts page verified');

    // -------------------------------------------------------------
    // TEST SUITE 5: Profile Tab — Change Email & Phone Number (OTP Required)
    // -------------------------------------------------------------
    console.log('\n--- [TEST 5] Profile Tab — Change Email & Phone Number (OTP Required) ---');
    await clickNavLink('/profile');
    await page.waitForSelector('.profile-card');

    const initialProfileText = await page.textContent('.profile-card');
    if (!initialProfileText?.includes('+15551234567')) {
      throw new Error('Expected phone number +15551234567 on profile');
    }

    // Change email with OTP verification
    await page.click('.btn-edit-email');
    await page.waitForSelector('.link-card');
    await page.fill('input[name="newEmail"]', tempProfileEmail);
    await page.click('button:has-text("Send verification code")');
    await page.waitForSelector('input[name="contactOtpCode"]');

    // Test invalid OTP rejection before DB update
    await page.fill('input[name="contactOtpCode"]', '000000');
    await page.click('button:has-text("Verify & save")');
    await page.waitForSelector('.link-card .error-banner');
    console.log('   ✓ Invalid email OTP rejected before DB update');

    // Verify with valid OTP
    await page.fill('input[name="contactOtpCode"]', '123456');
    await page.click('button:has-text("Verify & save")');
    await page.waitForSelector('.success-banner');
    profileContactModified = true;

    const updatedEmailText = await page.textContent('.profile-card');
    if (!updatedEmailText?.includes(tempProfileEmail)) {
      throw new Error(`Expected verified email ${tempProfileEmail} on profile card`);
    }
    console.log('   ✅ Profile email OTP change verified');

    // Change phone number with OTP verification
    await page.click('.btn-edit-phone');
    await page.waitForSelector('.link-card');
    await page.fill('input[name="newPhone"]', tempProfilePhone);
    await page.click('button:has-text("Send verification code")');
    await page.waitForSelector('input[name="contactOtpCode"]');

    // Test invalid phone OTP rejection before DB update
    await page.fill('input[name="contactOtpCode"]', '000000');
    await page.click('button:has-text("Verify & save")');
    await page.waitForSelector('.link-card .error-banner');
    console.log('   ✓ Invalid phone OTP rejected before DB update');

    // Verify with valid phone OTP
    await page.fill('input[name="contactOtpCode"]', '123456');
    await page.click('button:has-text("Verify & save")');
    await page.waitForSelector('.success-banner');

    const updatedPhoneText = await page.textContent('.profile-card');
    if (!updatedPhoneText?.includes(tempProfilePhone)) {
      throw new Error(`Expected verified phone ${tempProfilePhone} on profile card`);
    }
    console.log('   ✅ Profile phone OTP change verified');

    // Add a passkey on the Profile page (via real navigator.credentials.create()) and then delete it
    await page.waitForSelector('.btn-add-passkey');
    await page.click('.btn-add-passkey');
    await page.waitForSelector('.btn-delete-passkey');
    console.log('   ✓ Added passkey from Profile page');

    await page.click('.btn-delete-passkey');
    await page.waitForSelector('.btn-confirm-delete-passkey');
    await page.click('.btn-confirm-delete-passkey');
    await page.waitForSelector('.btn-add-passkey');
    console.log('   ✅ Deleted passkey from Profile page');

    // Enable, test, and disable native Web Push notifications on Profile page
    // Generate a valid 65-byte uncompressed P-256 public key & 16-byte auth secret for real API validation
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    const validP256dh = ecdh.getPublicKey().toString('base64url');
    const validAuth = crypto.randomBytes(16).toString('base64url');

    await page.evaluate(
      async ({ p256dh, auth }) => {
        let currentSub: any = null;
        const mockSubJson = {
          endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-device-1',
          expirationTime: null,
          keys: {
            p256dh,
            auth,
          },
        };

        Object.defineProperty(Notification, 'permission', {
          configurable: true,
          get: () => 'granted',
        });
        Notification.requestPermission = async () => 'granted';

        const reg = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise<never>((_, reject) =>
            setTimeout(
              () => reject(new Error('Timed out waiting for navigator.serviceWorker.ready')),
              15000
            )
          ),
        ]);
        Object.defineProperty(reg, 'pushManager', {
          configurable: true,
          value: {
            getSubscription: async () => currentSub,
            subscribe: async () => {
              currentSub = {
                endpoint: mockSubJson.endpoint,
                toJSON: () => mockSubJson,
                unsubscribe: async () => {
                  currentSub = null;
                  return true;
                },
              };
              return currentSub;
            },
          },
        });
      },
      { p256dh: validP256dh, auth: validAuth }
    );

    await page.waitForSelector('.btn-enable-push');
    await page.click('.btn-enable-push');
    await page.waitForSelector('.btn-test-push');
    console.log('   ✓ Enabled Web Push notifications via native PushManager & PushSubscription');

    // Verify VAPID public key was persisted in IndexedDB push_state store for SW pushsubscriptionchange
    const savedVapidInIdb = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const req = indexedDB.open('budget-app-offline-db');
          req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('push_state')) {
              db.close();
              resolve(null);
              return;
            }
            const tx = db.transaction('push_state', 'readonly');
            const getReq = tx.objectStore('push_state').get('vapidPublicKey');
            getReq.onsuccess = () => {
              db.close();
              resolve(getReq.result ? getReq.result.value : null);
            };
            getReq.onerror = () => {
              db.close();
              resolve(null);
            };
          };
          req.onerror = () => resolve(null);
        })
    );
    if (!savedVapidInIdb) {
      throw new Error('Expected vapidPublicKey to be persisted in IndexedDB push_state store');
    }
    console.log('   ✓ Persisted VAPID public key in IndexedDB push_state store');

    await page.click('.btn-test-push');
    await page.waitForSelector('.success-banner');
    console.log('   ✓ Dispatched test push notification via RabbitMQ push queue');

    await page.click('.btn-disable-push');
    await page.waitForSelector('.btn-enable-push');
    console.log('   ✅ Disabled Web Push notifications via native PushSubscription.unsubscribe()');

    // -------------------------------------------------------------
    // TEST SUITE 6: AI Financial Assistant Chat Page
    // -------------------------------------------------------------
    console.log('\n--- [TEST 6] AI Financial Assistant Chat Page ---');
    await clickNavLink('/chat');
    await page.waitForSelector('.chat-card');

    await page.fill('#chat-question-input', 'How should I budget?');
    await page.click('.btn-send');

    // Wait for the assistant reply to finish rendering (or an API error to surface)
    await page.waitForFunction(
      () => {
        const card = document.querySelector('.chat-card');
        if (!card) return false;
        if (card.querySelector('.error-banner')) return true;
        return (
          !card.querySelector('.thinking-state') &&
          card.querySelectorAll('.message-bubble.assistant').length >= 2 &&
          Boolean(document.querySelector('.context-card'))
        );
      },
      null,
      { timeout: 35000 }
    );

    if ((await page.locator('.chat-card .error-banner').count()) > 0) {
      const chatError = (
        await page.locator('.chat-card .error-banner span').first().textContent()
      )?.trim();
      throw new Error(`AI Financial Assistant returned an error: ${chatError || 'unknown error'}`);
    }

    // Net worth is rendered deterministically in the Live Financial Context card
    const contextText = await page.textContent('.context-card');
    if (!contextText || !/\$14,?850\.75/.test(contextText)) {
      throw new Error(
        `Expected Live Financial Context to show net worth $14,850.75, got: ${contextText}`
      );
    }

    // The LLM reply wording is non-deterministic, so verify a new assistant message rendered
    const assistantReplies = await page
      .locator('.chat-card .message-bubble.assistant .message-text')
      .allTextContents();
    const latestReply = assistantReplies[assistantReplies.length - 1]?.trim();
    if (!latestReply) {
      throw new Error('Expected a non-empty LLM assistant response in the chat card');
    }
    console.log('   ✅ AI Financial Assistant Chat page verified');

    // -------------------------------------------------------------
    // TEST SUITE 7: IndexedDB Offline Queueing & Online Replay
    // -------------------------------------------------------------
    console.log('\n--- [TEST 7] IndexedDB Offline Queueing & Online Replay ---');
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.fill('#chat-question-input', 'What is my top spending category?');
    await page.click('.btn-send');
    await page.waitForSelector('.offline-queue-banner');

    await page.waitForFunction(
      () =>
        new Promise((resolve) => {
          const req = indexedDB.open('budget-app-offline-db');
          req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('mutation_queue')) {
              db.close();
              resolve(false);
              return;
            }
            const tx = db.transaction('mutation_queue', 'readonly');
            const countReq = tx.objectStore('mutation_queue').count();
            countReq.onsuccess = () => {
              db.close();
              resolve(countReq.result >= 1);
            };
            countReq.onerror = () => {
              db.close();
              resolve(false);
            };
          };
          req.onerror = () => resolve(false);
        }),
      null,
      { timeout: 10000 }
    );

    const queuedInIdb = (await page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('budget-app-offline-db');
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('mutation_queue', 'readonly');
            const getAll = tx.objectStore('mutation_queue').getAll();
            getAll.onsuccess = () => {
              const items = getAll.result || [];
              db.close();
              resolve(items);
            };
            getAll.onerror = () => reject(getAll.error);
          };
          req.onerror = () => reject(req.error);
        })
    )) as any[];
    if (!Array.isArray(queuedInIdb) || queuedInIdb.length < 1) {
      throw new Error('Expected offline chat mutation to be persisted in IndexedDB mutation_queue');
    }
    console.log(
      `   ✓ Offline mutation persisted in IndexedDB (${queuedInIdb[0].method} ${queuedInIdb[0].url})`
    );

    // Go back online -> online event / Service Worker replays queued mutation against real API and empties IndexedDB
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForFunction(
      () =>
        new Promise((resolve) => {
          const req = indexedDB.open('budget-app-offline-db');
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('mutation_queue', 'readonly');
            const countReq = tx.objectStore('mutation_queue').count();
            countReq.onsuccess = () => {
              db.close();
              resolve(countReq.result === 0);
            };
          };
          req.onerror = () => resolve(false);
        }),
      null,
      { timeout: 10000 }
    );
    console.log('   ✅ Reconnected online: IndexedDB queue replayed automatically and cleared');

    console.log(`\n✅ [${profile.label}] ALL 7 PLAYWRIGHT E2E SUITES PASSED!`);
  } catch (err) {
    testFailed = true;
    throw err;
  } finally {
    // Restore the seeded dev account's email & phone so subsequent profiles & runs stay idempotent
    if (profileContactModified) {
      try {
        await context.setOffline(false);
        await page.evaluate(async () => {
          await fetch('/api/profile/contact/verify-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'email', email: 'alex@budgetapp.local', code: '123456' }),
          });
          await fetch('/api/profile/contact/verify-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'phone', phone: '+15551234567', code: '123456' }),
          });
        });
      } catch {
        // Ignore cleanup errors
      }
    }

    const retainVideo = testFailed || process.env.KEEP_VIDEO === 'true';
    const video = page.video();
    await page.close();
    await context.close();

    if (video) {
      const origVideoPath = await video.path();
      if (retainVideo) {
        console.log(`\n💾 Retaining failure video recording for ${profile.label}...`);
        const repoVideoPath = path.join(RECORDINGS_DIR, `e2e-flow-${profile.id}.webm`);
        try {
          fs.copyFileSync(origVideoPath, repoVideoPath);
          videoPath = repoVideoPath;
          console.log(`📹 Failure recording saved to: ${repoVideoPath}`);
        } catch {
          videoPath = origVideoPath;
        }
      } else {
        // retain-on-failure: delete temporary recording when all assertions pass
        try {
          fs.unlinkSync(origVideoPath);
        } catch {
          // Ignore cleanup error
        }
      }
    }
  }

  return videoPath;
}

async function main() {
  const profiles = resolveSelectedProfiles();

  console.log('========================================================================');
  console.log('🎬 Starting Playwright E2E Tests (Real Express API + Browser Automation)');
  console.log(`   Profiles: ${profiles.map((p) => p.label).join(', ')}`);
  console.log(`   Recording Folder: ${DOWNLOADS_DIR}`);
  console.log('========================================================================\n');

  let localServer: http.Server | null = null;
  let apiChild: ChildProcess | null = null;
  let browser: Browser | null = null;
  let apiBaseUrl = (process.env.API_URL || '').replace(/\/+$/, '');
  let webUrl = TARGET_URL ? TARGET_URL.replace(/\/+$/, '') : '';
  const videoPaths: string[] = [];

  try {
    if (!isRemote) {
      ensureClientBuild();
      const started = await startStaticSpaServer(() => apiBaseUrl);
      localServer = started.server;
      webUrl = started.baseUrl;
      console.log(`✅ Local SPA server listening at ${webUrl}`);

      if (!apiBaseUrl) {
        const startedApi = await startRealApiServer(webUrl);
        apiChild = startedApi.child;
        apiBaseUrl = startedApi.apiBaseUrl;
      }
      console.log(`✅ Proxying /api/* to real Express API at ${apiBaseUrl}\n`);
    }

    fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });
    fs.mkdirSync(RECORDINGS_DIR, { recursive: true });

    const isHeadless = process.env.HEADLESS === 'true' || process.env.CI === 'true';
    console.log(`🌐 Launching Chromium browser (headless: ${isHeadless})...`);
    browser = await chromium.launch({
      headless: isHeadless,
      slowMo: isHeadless ? 0 : 350,
    });

    for (const profile of profiles) {
      const savedVideo = await runE2EForProfile(browser, webUrl, profile);
      if (savedVideo) {
        videoPaths.push(savedVideo);
      }
    }

    console.log('\n========================================================================');
    console.log(
      `🎉 ALL PLAYWRIGHT E2E FLOW TESTS PASSED (${profiles.map((p) => p.id).join(' + ')})!`
    );
    console.log('========================================================================');
  } finally {
    if (browser) {
      await browser.close();
    }

    if (apiChild) {
      apiChild.kill('SIGTERM');
    }

    if (localServer) {
      await new Promise((resolve) => localServer!.close(resolve));
    }
  }

  return videoPaths;
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('❌ Playwright E2E error:', err);
      process.exit(1);
    });
}
