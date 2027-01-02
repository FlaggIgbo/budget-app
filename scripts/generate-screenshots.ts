import fs = require('node:fs');
import http = require('node:http');
import path = require('node:path');
import { execSync } from 'node:child_process';
import { chromium, type Locator, type Page } from 'playwright';

// When run via tsx, esbuild injects `__name(fn, "name")` helpers into named
// functions. Callbacks passed to page.evaluate()/addInitScript() are serialized
// into the browser, where that helper does not exist, so define a no-op shim.
const TSX_NAME_SHIM = 'globalThis.__name = globalThis.__name || ((fn) => fn);';

const ROOT_DIR = path.resolve(__dirname, '..');
const CLIENT_DIR = path.resolve(ROOT_DIR, 'client');
const DIST_BROWSER_DIR = path.resolve(CLIENT_DIR, 'dist/client/browser');
const SCREENSHOTS_DIR = path.resolve(ROOT_DIR, 'screenshots');

const MIME_TYPES = {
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

const MOCK_NET_WORTH = {
  netWorth: 14850.75,
  totalAssets: 16250.0,
  totalLiabilities: 1399.25,
  accounts: [
    {
      id: 'acc_chase_chk',
      enrollmentId: 'enr_chase',
      name: 'Total Checking',
      lastFour: '4421',
      type: 'depository',
      subtype: 'checking',
      institutionName: 'Chase',
      balance: 4250.0,
      isAsset: true,
    },
    {
      id: 'acc_chase_sav',
      enrollmentId: 'enr_chase',
      name: 'Premier Savings',
      lastFour: '8890',
      type: 'depository',
      subtype: 'savings',
      institutionName: 'Chase',
      balance: 12000.0,
      isAsset: true,
    },
    {
      id: 'acc_amex_plat',
      enrollmentId: 'enr_amex',
      name: 'Blue Cash Preferred',
      lastFour: '3005',
      type: 'credit',
      subtype: 'credit_card',
      institutionName: 'American Express',
      balance: -1399.25,
      isAsset: false,
    },
  ],
};

const MOCK_DASHBOARD_SUMMARY = {
  incomeVsExpenses: [
    { month: '2026-09', income: 6200.0, expenses: 3850.5 },
    { month: '2026-10', income: 6200.0, expenses: 4120.0 },
    { month: '2026-11', income: 6450.0, expenses: 3490.25 },
  ],
  spendingByCategory: [
    { category: 'Rent And Utilities', amount: 1850.0 },
    { category: 'Food And Drink', amount: 685.5 },
    { category: 'General Merchandise', amount: 492.75 },
    { category: 'Transportation', amount: 262.0 },
    { category: 'Entertainment', amount: 200.0 },
  ],
  recentTransactions: [
    {
      id: 'txn_1',
      enrollmentId: 'enr_chase',
      accountId: 'acc_chase_chk',
      date: '2026-11-15',
      description: 'Acme Corp Direct Deposit',
      amount: 3225.0,
      category: 'Income',
      accountName: 'Total Checking',
      institutionName: 'Chase',
    },
    {
      id: 'txn_2',
      enrollmentId: 'enr_amex',
      accountId: 'acc_amex_plat',
      date: '2026-11-14',
      description: 'Whole Foods Market',
      amount: -142.8,
      category: 'Food And Drink',
      accountName: 'Blue Cash Preferred',
      institutionName: 'American Express',
    },
    {
      id: 'txn_3',
      enrollmentId: 'enr_chase',
      accountId: 'acc_chase_chk',
      date: '2026-11-12',
      description: 'Avalon Communities Rent',
      amount: -1850.0,
      category: 'Rent And Utilities',
      accountName: 'Total Checking',
      institutionName: 'Chase',
    },
    {
      id: 'txn_4',
      enrollmentId: 'enr_amex',
      accountId: 'acc_amex_plat',
      date: '2026-11-10',
      description: 'Blue Bottle Coffee',
      amount: -18.5,
      category: 'Food And Drink',
      pending: true,
      accountName: 'Blue Cash Preferred',
      institutionName: 'American Express',
    },
    {
      id: 'txn_5',
      enrollmentId: 'enr_amex',
      accountId: 'acc_amex_plat',
      date: '2026-11-08',
      description: 'Target',
      amount: -94.2,
      category: 'General Merchandise',
      accountName: 'Blue Cash Preferred',
      institutionName: 'American Express',
    },
  ],
  quickStats: {
    thisMonthIncome: 6450.0,
    thisMonthExpenses: 3490.25,
    lastMonthIncome: 6200.0,
    lastMonthExpenses: 4120.0,
    ytdIncome: 18850.0,
    ytdExpenses: 11460.75,
    momIncomeChangePct: 4.0,
    momExpensesChangePct: -15.3,
  },
};

const MOCK_MONTHLY_BUDGET = {
  month: '2026-12',
  summary: {
    totalTarget: 3160.0,
    totalCarryOver: 140.0,
    totalBudgeted: 3300.0,
    budgetedNetSpent: 2405.83,
    unbudgetedNetSpent: 120.0,
    totalNetSpent: 2525.83,
    remainingBudget: 774.17,
    daysLeft: 6,
    dailyPace: 129.03,
  },
  categories: [
    {
      category: 'Bills & Utilities',
      target: 150.0,
      carryOver: 17.9,
      netSpent: 118.4,
      available: 49.5,
      isOverride: false,
      defaultTarget: 150.0,
    },
    {
      category: 'Entertainment',
      target: 60.0,
      carryOver: 25.0,
      netSpent: 34.98,
      available: 50.02,
      isOverride: false,
      defaultTarget: 60.0,
    },
    {
      category: 'Food & Drink',
      target: 250.0,
      carryOver: 0.0,
      netSpent: 218.5,
      available: 31.5,
      isOverride: true,
      defaultTarget: 200.0,
    },
    {
      category: 'Groceries',
      target: 450.0,
      carryOver: 37.5,
      netSpent: 257.15,
      available: 230.35,
      isOverride: false,
      defaultTarget: 450.0,
    },
    {
      category: 'Housing',
      target: 1850.0,
      carryOver: 0.0,
      netSpent: 1850.0,
      available: 0.0,
      isOverride: false,
      defaultTarget: 1850.0,
    },
    {
      category: 'Shopping',
      target: 250.0,
      carryOver: 41.6,
      netSpent: -35.8,
      available: 327.4,
      isOverride: false,
      defaultTarget: 250.0,
    },
    {
      category: 'Transportation',
      target: 150.0,
      carryOver: 18.0,
      netSpent: 42.6,
      available: 125.4,
      isOverride: false,
      defaultTarget: 150.0,
    },
  ],
  unbudgeted: [{ category: 'Travel', netSpent: 120.0 }],
};

const MOCK_ENROLLMENTS = [
  {
    id: '1',
    enrollmentId: 'enr_chase',
    institutionName: 'Chase',
    syncCursor: 'cur_chase_1',
    createdAt: '2026-11-01T12:00:00.000Z',
  },
  {
    id: '2',
    enrollmentId: 'enr_amex',
    institutionName: 'American Express',
    syncCursor: 'cur_amex_1',
    createdAt: '2026-11-02T12:00:00.000Z',
  },
];

const MOCK_ACCOUNTS_BY_ENROLLMENT = {
  enr_chase: [
    {
      id: 'acc_chase_chk',
      name: 'Total Checking',
      last_four: '4421',
      type: 'depository',
      subtype: 'checking',
    },
    {
      id: 'acc_chase_sav',
      name: 'Premier Savings',
      last_four: '8890',
      type: 'depository',
      subtype: 'savings',
    },
  ],
  enr_amex: [
    {
      id: 'acc_amex_plat',
      name: 'Blue Cash Preferred',
      last_four: '3005',
      type: 'credit',
      subtype: 'credit_card',
    },
  ],
};

// Build Angular frontend so static bundle reflects latest templates and styles
function ensureClientBuild() {
  console.log('🔨 Building Angular client bundle for deterministic preview server...');
  execSync('npm --prefix client run build -- --configuration development', {
    cwd: ROOT_DIR,
    stdio: 'pipe',
  });
}

// Start an ephemeral static HTTP server with SPA fallback to index.html
function startStaticSpaServer(): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      let pathname = decodeURIComponent(parsedUrl.pathname);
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
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

// Inject styles to freeze animations, spinners, carets, and guarantee modern sans-serif typography
async function applyDeterministicStyles(page) {
  await page.addStyleTag({
    content: `
      *, *::before, *::after {
        animation-duration: 0s !important;
        animation-delay: 0s !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
        caret-color: transparent !important;
      }
      .mat-ripple, .mat-mdc-button-persistent-ripple, .mat-mdc-button-ripple {
        display: none !important;
      }
      html, body, h1, h2, h3, h4, h5, h6, p, span:not(.material-icons), button, input, label, div,
      .mat-mdc-card-title, .mat-mdc-card-subtitle, .subtitle, .section-eyebrow {
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;
      }
    `,
  });
}

// Configure mocked API responses on a Playwright page
async function setupApiMockRoutes(page, options: Record<string, any> = {}) {
  const {
    authenticated = true,
    emptyData = false,
    profileEmail = 'alex@budgetapp.local',
    plaidConfigured = true,
    hasPasskey = false,
    passkeyCreatedAt = hasPasskey ? '2026-11-15T12:00:00.000Z' : null,
    signupPasskeyOptionsStatus = 200,
    pushConfigured = true,
    pushSubscriptionCount = 0,
    configStatus = 200,
    holdEnrollments = false,
    enrollmentsStatus = 200,
    enrollmentsErrorMessage = 'We could not load your connected institutions. Please try again.',
    rejectTransactionUpdate = false,
  } = options;

  await page.addInitScript(() => {
    if (typeof Notification !== 'undefined') {
      try {
        Object.defineProperty(Notification, 'permission', {
          configurable: true,
          get: () => 'default',
        });
      } catch {
        // Ignore if non-configurable
      }
    }
    const style = document.createElement('style');
    style.textContent = `
      html, body, h1, h2, h3, h4, h5, h6, p, span:not(.material-icons), button, input, label, div,
      .mat-mdc-card-title, .mat-mdc-card-subtitle, .subtitle, .section-eyebrow {
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;
      }
    `;
    if (document.head) {
      document.head.appendChild(style);
    } else {
      document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));
    }
  });

  await page.context().route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;

    if (pathname.endsWith('/api/health')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', message: 'Budget App API is running' }),
      });
    }

    if (pathname.endsWith('/api/config')) {
      if (configStatus >= 400) {
        return route.fulfill({
          status: configStatus,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Bank connection settings unavailable' }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          environment: 'development',
          plaidConfigured,
          plaidEnvironment: 'sandbox',
          authSandbox: { phone: '+15551234567', otp: '123456' },
        }),
      });
    }

    if (pathname.endsWith('/api/auth/me')) {
      if (!authenticated) {
        return route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Not authenticated' }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: {
            id: 'usr_1',
            firstName: 'Alex',
            lastName: 'Demo',
            phone: '+15551234567',
            email: profileEmail,
            hasPasskey,
            passkeyCreatedAt,
          },
        }),
      });
    }

    if (pathname.endsWith('/api/auth/passkey/login/options')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, hasPasskey: false }),
      });
    }

    if (pathname.endsWith('/api/otp/request')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, message: 'OTP sent (sandbox: use 123456)' }),
      });
    }

    if (pathname.endsWith('/api/otp/verify')) {
      let body: Record<string, any> = {};
      try {
        body = route.request().postDataJSON() || {};
      } catch {
        body = {};
      }
      if (body.phone && body.phone !== '+15551234567') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            requiresSignup: true,
            phone: body.phone,
            signupToken: 'tok_screenshot_signup',
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          requiresSignup: false,
          user: {
            id: 'usr_1',
            firstName: 'Alex',
            lastName: 'Demo',
            phone: '+15551234567',
            email: profileEmail,
          },
        }),
      });
    }

    if (pathname.endsWith('/api/auth/signup/request-email-otp')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, message: 'Verification code sent' }),
      });
    }

    if (pathname.endsWith('/api/auth/signup/verify-email-otp')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, emailVerified: true }),
      });
    }

    if (pathname.endsWith('/api/auth/signup/passkey/options')) {
      if (signupPasskeyOptionsStatus >= 500) {
        return route.fulfill({
          status: signupPasskeyOptionsStatus,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Internal server error' }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          options: {
            challenge: 'c2NyZWVuc2hvdC1jaGFsbGVuZ2U',
            rp: { name: 'Budget App', id: 'localhost' },
            user: { id: 'dXNyXzI', name: '+15559990001', displayName: 'Jordan Lee' },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          },
        }),
      });
    }

    if (pathname.endsWith('/api/auth/signup/complete')) {
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          user: {
            id: 'usr_2',
            firstName: 'Jordan',
            lastName: 'Lee',
            phone: '+15559990001',
            email: 'jordan@example.com',
            hasPasskey: false,
            passkeyCreatedAt: null,
          },
        }),
      });
    }

    if (pathname.endsWith('/api/bank/net-worth')) {
      const payload = emptyData
        ? { netWorth: 0, totalAssets: 0, totalLiabilities: 0, accounts: [] }
        : MOCK_NET_WORTH;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(payload),
      });
    }

    if (pathname.endsWith('/api/bank/dashboard-summary')) {
      const payload = emptyData
        ? {
            incomeVsExpenses: [],
            spendingByCategory: [],
            recentTransactions: [],
            quickStats: {
              thisMonthIncome: 0,
              thisMonthExpenses: 0,
              lastMonthIncome: 0,
              lastMonthExpenses: 0,
              ytdIncome: 0,
              ytdExpenses: 0,
              momIncomeChangePct: 0,
              momExpensesChangePct: 0,
            },
          }
        : MOCK_DASHBOARD_SUMMARY;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(payload),
      });
    }

    if (pathname.endsWith('/api/budgets')) {
      const payload = emptyData
        ? {
            month: '2026-12',
            summary: {
              totalTarget: 0,
              totalCarryOver: 0,
              totalBudgeted: 0,
              budgetedNetSpent: 0,
              unbudgetedNetSpent: 0,
              totalNetSpent: 0,
              remainingBudget: 0,
              daysLeft: 6,
              dailyPace: 0,
            },
            categories: [],
            unbudgeted: [],
          }
        : MOCK_MONTHLY_BUDGET;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(payload),
      });
    }

    if (pathname.endsWith('/api/bank/enrollments')) {
      if (holdEnrollments) {
        return new Promise(() => {});
      }
      if (enrollmentsStatus >= 400) {
        return route.fulfill({
          status: enrollmentsStatus,
          contentType: 'application/json',
          body: JSON.stringify({ error: enrollmentsErrorMessage }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(emptyData ? [] : MOCK_ENROLLMENTS),
      });
    }

    if (pathname.includes('/api/bank/enrollments/') && pathname.endsWith('/accounts')) {
      const parts = pathname.split('/');
      const enrollmentId = parts[parts.length - 2];
      const accounts = MOCK_ACCOUNTS_BY_ENROLLMENT[enrollmentId] || [];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(accounts),
      });
    }

    if (pathname.endsWith('/api/profile')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'usr_1',
          firstName: 'Alex',
          lastName: 'Demo',
          phone: '+15551234567',
          email: profileEmail,
          hasPasskey,
          passkeyCreatedAt,
        }),
      });
    }

    if (pathname.endsWith('/api/profile/contact/request-otp')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, message: 'Verification code sent' }),
      });
    }

    if (pathname.endsWith('/api/profile/contact/verify-otp')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          user: {
            id: 'usr_1',
            firstName: 'Alex',
            lastName: 'Demo',
            phone: '+15551234567',
            email: 'alex@example.com',
          },
        }),
      });
    }

    if (pathname.endsWith('/api/push/vapid-public-key')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          configured: pushConfigured,
          vapidPublicKey: pushConfigured ? 'BAECAwQFBgcICQoLDA0ODw' : null,
        }),
      });
    }

    if (pathname.endsWith('/api/push/subscriptions')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ count: pushSubscriptionCount, subscriptions: [] }),
      });
    }

    if (pathname.endsWith('/api/bank/transactions/txn_2') && rejectTransactionUpdate) {
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'This transaction was removed by a newer bank sync and can no longer be updated.',
        }),
      });
    }

    if (pathname.endsWith('/api/chat/ask')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          todo: true,
          ollamaConfigured: false,
          question: 'How should I budget?',
          reply:
            '[LLM Assistant Stub] Based on your PostgreSQL & MINIO statement data: your current net worth is $14850.75, with $6450.00 in monthly income and $3490.25 in monthly expenses (top spending category: Rent And Utilities).',
          contextSummary: {
            netWorth: 14850.75,
            thisMonthIncome: 6450.0,
            thisMonthExpenses: 3490.25,
            topCategory: 'Rent And Utilities',
            statementsCount: 2,
            storageProvider: 'minio',
          },
          historyLength: 2,
        }),
      });
    }

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({}),
    });
  });
}

async function seedOfflineMutationQueue(
  page: Page,
  baseUrl: string,
  mutations: Array<{
    url: string;
    method: string;
    body: unknown;
    headers: Record<string, string>;
  }>
) {
  // Load a non-app static file on the origin so IndexedDB can be seeded before Angular starts.
  await page.goto(`${baseUrl}/manifest.webmanifest`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async (items) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('budget-app-offline-db', 3);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains('mutation_queue')) {
          const store = database.createObjectStore('mutation_queue', {
            keyPath: 'id',
            autoIncrement: true,
          });
          store.createIndex('by_createdAt', 'createdAt', { unique: false });
        }
        if (!database.objectStoreNames.contains('dropped_actions')) {
          const droppedStore = database.createObjectStore('dropped_actions', {
            keyPath: 'id',
            autoIncrement: true,
          });
          droppedStore.createIndex('by_droppedAt', 'droppedAt', { unique: false });
        }
        if (!database.objectStoreNames.contains('push_state')) {
          database.createObjectStore('push_state', { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('mutation_queue', 'readwrite');
      const store = tx.objectStore('mutation_queue');
      for (const item of items) {
        store.add({
          ...item,
          createdAt: Date.now(),
          retries: 0,
        });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, mutations);
}

async function generateScreenshots() {
  console.log('🚀 Starting screenshot generation...');

  ensureClientBuild();

  const { server, baseUrl } = await startStaticSpaServer();
  console.log(`📡 Local preview server running at ${baseUrl}`);

  const savedFiles: string[] = [];
  const browser = await chromium.launch();
  const originalNewPage = browser.newPage.bind(browser);

  try {
    for (const colorScheme of ['light', 'dark'] as const) {
      const themeFolder = colorScheme === 'dark' ? 'dark-mode' : 'light-mode';
      const desktopComponentsDir = path.join(SCREENSHOTS_DIR, 'desktop', themeFolder, 'components');
      const desktopPagesDir = path.join(SCREENSHOTS_DIR, 'desktop', themeFolder, 'pages');
      const mobilePagesDir = path.join(SCREENSHOTS_DIR, 'mobile', themeFolder, 'pages');

      fs.mkdirSync(desktopComponentsDir, { recursive: true });
      fs.mkdirSync(desktopPagesDir, { recursive: true });
      fs.mkdirSync(mobilePagesDir, { recursive: true });

      const captureComponent = async (locator: Locator, filename: string) => {
        const relPath = `desktop/${themeFolder}/components/${filename}`;
        await locator.screenshot({ path: path.join(desktopComponentsDir, filename) });
        savedFiles.push(`screenshots/${relPath}`);
        console.log(`  ✓ ${relPath}`);
      };

      const capturePage = async (page: Page, viewport: 'desktop' | 'mobile', filename: string) => {
        const dir = viewport === 'desktop' ? desktopPagesDir : mobilePagesDir;
        const relPath = `${viewport}/${themeFolder}/pages/${filename}`;
        await page.screenshot({ path: path.join(dir, filename), fullPage: true });
        savedFiles.push(`screenshots/${relPath}`);
        console.log(`  ✓ ${relPath}`);
      };

      browser.newPage = async (...args: Parameters<typeof browser.newPage>) => {
        const [options, ...rest] = args;
        const newPage = await originalNewPage({ ...options, colorScheme }, ...rest);
        await newPage.addInitScript(TSX_NAME_SHIM);
        return newPage;
      };

      // ----------------------------------------------------
      // Section A: Component & Desktop Page Screenshots (1280x800)
      // ----------------------------------------------------
      console.log(
        `📸 [${colorScheme}] Capturing frontend components & desktop pages (1280x800)...`
      );

      // 1. Login Page (Phone Step & OTP Step)
      const loginPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(loginPage, { authenticated: false });
      // Freeze the 1-second resend countdown interval so baseline captures are deterministic
      await loginPage.addInitScript(() => {
        const realSetInterval = window.setInterval.bind(window);
        window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
          if (timeout === 1000) {
            return 0;
          }
          return realSetInterval(handler, timeout, ...args);
        }) as typeof window.setInterval;
      });
      await loginPage.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(loginPage);
      await loginPage.waitForSelector('.login .card');

      // Component: Login Card (Phone input)
      await captureComponent(loginPage.locator('.login .card'), 'login-card-phone.png');

      // Page: Login Page (Phone step)
      await capturePage(loginPage, 'desktop', 'login-page.png');

      // Component: Login Card (Invalid US phone validation error)
      await loginPage.fill('#phone', '+442079460958');
      await loginPage.locator('#phone').blur();
      await loginPage.waitForSelector('.login mat-error');
      await loginPage.mouse.move(0, 0);
      await applyDeterministicStyles(loginPage);
      await captureComponent(loginPage.locator('.login .card'), 'login-card-phone-error.png');

      // Advance to OTP verification step
      await loginPage.fill('#phone', '+15551234567');
      await loginPage.click('button[type="submit"]');
      await loginPage.waitForSelector('#otp');
      await applyDeterministicStyles(loginPage);

      // Component: Login Card (OTP input with resend countdown)
      await captureComponent(loginPage.locator('.login .card'), 'login-card-otp.png');

      // Page: Login Page (OTP step)
      await capturePage(loginPage, 'desktop', 'login-page-otp.png');
      await loginPage.close();

      // 1b. Sign Up Page (Details Step & Email OTP Step for new phone number)
      const signupPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(signupPage, { authenticated: false });
      await signupPage.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' });
      await signupPage.fill('#phone', '+15559990001');
      await signupPage.click('button[type="submit"]');
      await signupPage.waitForSelector('#otp');
      await signupPage.fill('#otp', '123456');
      await signupPage.click('button[type="submit"]');
      await signupPage.waitForURL('**/signup');
      await signupPage.waitForSelector('#firstName');
      await signupPage.fill('#firstName', 'Jordan');
      await signupPage.fill('#lastName', 'Lee');

      // Component: Sign Up Card (Invalid email validation error)
      await signupPage.fill('#email', 'invalid-email');
      await signupPage.locator('#email').blur();
      await signupPage.waitForSelector('.signup mat-error');
      await signupPage.mouse.move(0, 0);
      await applyDeterministicStyles(signupPage);
      await captureComponent(signupPage.locator('.signup .card'), 'signup-card-email-error.png');

      await signupPage.fill('#email', 'jordan@example.com');
      await applyDeterministicStyles(signupPage);

      // Component: Sign Up Card (Details step)
      await captureComponent(signupPage.locator('.signup .card'), 'signup-card-details.png');

      // Page: Sign Up Page (Details step)
      await capturePage(signupPage, 'desktop', 'signup-page.png');

      // Advance to Sign Up Email OTP step
      await signupPage.click('button[type="submit"]');
      await signupPage.waitForSelector('#emailOtp');
      await applyDeterministicStyles(signupPage);

      // Component: Sign Up Card (Email OTP step)
      await captureComponent(signupPage.locator('.signup .card'), 'signup-card-email-otp.png');

      // Page: Sign Up Page (Email OTP step)
      await capturePage(signupPage, 'desktop', 'signup-page-email-otp.png');

      // Advance to Sign Up Passkey creation step
      await signupPage.fill('#emailOtp', '123456');
      await signupPage.click('button[type="submit"]');
      await signupPage.waitForSelector('.btn-create-passkey');
      await applyDeterministicStyles(signupPage);

      // Component: Sign Up Card (Passkey creation step)
      await captureComponent(signupPage.locator('.signup .card'), 'signup-card-passkey.png');

      // Page: Sign Up Page (Passkey creation step)
      await capturePage(signupPage, 'desktop', 'signup-page-passkey.png');

      // Trigger user error on passkey creation to capture the warning banner & Skip option
      await signupPage.evaluate(() => {
        Object.defineProperty(navigator, 'credentials', {
          configurable: true,
          value: {
            create: () => Promise.reject(new DOMException('User cancelled', 'NotAllowedError')),
            get: () => Promise.reject(new DOMException('User cancelled', 'NotAllowedError')),
          },
        });
      });
      await signupPage.click('.btn-create-passkey');
      await signupPage.waitForSelector('.warning-banner');
      await signupPage.waitForSelector('.btn-skip-passkey');
      await signupPage.evaluate(() => {
        (document.activeElement as HTMLElement)?.blur();
      });
      await signupPage.mouse.move(0, 0);
      await applyDeterministicStyles(signupPage);

      // Component: Sign Up Card (Passkey warning banner + Skip button)
      await captureComponent(
        signupPage.locator('.signup .card'),
        'signup-card-passkey-warning.png'
      );
      await signupPage.close();

      // 2. Dashboard Page & Dashboard Components
      const dashPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(dashPage, { authenticated: true });
      await dashPage.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(dashPage);
      await dashPage.waitForSelector('.net-worth-card');

      const dashComponents = [
        { selector: '.net-worth-card', filename: 'net-worth-card.png' },
        { selector: '.section-card.income-expenses', filename: 'income-vs-expenses-card.png' },
        { selector: '.section-card.spending-category', filename: 'spending-by-category-card.png' },
        { selector: '.quick-stats', filename: 'quick-stats-grid.png' },
        { selector: '.section-card.recent-transactions', filename: 'transactions-card.png' },
      ];

      for (const target of dashComponents) {
        const locator = dashPage.locator(target.selector);
        await locator.waitFor({ state: 'visible' });
        await captureComponent(locator, target.filename);
      }

      // Page: Dashboard Page (Populated — scroll back to top so sticky toolbar stays aligned)
      await dashPage.evaluate(() => window.scrollTo(0, 0));
      await capturePage(dashPage, 'desktop', 'dashboard-page.png');

      // Page: Dashboard Page Empty State
      const emptyDashPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(emptyDashPage, { authenticated: true, emptyData: true });
      await emptyDashPage.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(emptyDashPage);
      await emptyDashPage.waitForSelector('.net-worth-card');
      await capturePage(emptyDashPage, 'desktop', 'dashboard-page-empty.png');
      await emptyDashPage.close();

      // Dialog: Transaction Detail
      await dashPage.locator('.ledger-table tr td .txn-main').first().click();
      await dashPage.waitForSelector('.mat-mdc-dialog-container');
      await applyDeterministicStyles(dashPage);
      await captureComponent(
        dashPage.locator('.mat-mdc-dialog-container'),
        'transaction-detail-dialog.png'
      );
      await dashPage.keyboard.press('Escape');
      await dashPage.waitForSelector('.mat-mdc-dialog-container', { state: 'hidden' });

      // Dialog: Categorization Rules
      await dashPage.click('.rules-btn');
      await dashPage.waitForSelector('.mat-mdc-dialog-container');
      await applyDeterministicStyles(dashPage);
      await captureComponent(dashPage.locator('.mat-mdc-dialog-container'), 'rules-dialog.png');
      await dashPage.keyboard.press('Escape');
      await dashPage.waitForSelector('.mat-mdc-dialog-container', { state: 'hidden' });

      await dashPage.close();

      // 2b. Budgets Page, Hero Card, and Edit Budget Dialog
      const budgetsPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(budgetsPage, { authenticated: true });
      await budgetsPage.goto(`${baseUrl}/budgets`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(budgetsPage);
      await budgetsPage.waitForSelector('.hero-card');

      await captureComponent(budgetsPage.locator('.hero-card'), 'budget-hero-card.png');
      await capturePage(budgetsPage, 'desktop', 'budgets-page.png');

      await budgetsPage.locator('.category-row').first().click();
      await budgetsPage.waitForSelector('.mat-mdc-dialog-container');
      await applyDeterministicStyles(budgetsPage);
      await captureComponent(budgetsPage.locator('.mat-mdc-dialog-container'), 'budget-dialog.png');
      await budgetsPage.keyboard.press('Escape');
      await budgetsPage.waitForSelector('.mat-mdc-dialog-container', { state: 'hidden' });
      await budgetsPage.close();

      // 3. Bank Accounts Page & Enrollment Card Component
      const accountsPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(accountsPage, { authenticated: true });
      await accountsPage.goto(`${baseUrl}/accounts`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(accountsPage);
      await accountsPage.waitForSelector('.enrollment-card');

      // Component: Bank Enrollment Card
      await captureComponent(
        accountsPage.locator('.enrollment-card').first(),
        'bank-enrollment-card.png'
      );

      // Page: Bank Accounts Page (Connected)
      await capturePage(accountsPage, 'desktop', 'bank-accounts-page.png');

      // Dialog: Confirm bank disconnect
      await accountsPage.locator('.btn-disconnect').first().click();
      await accountsPage.waitForSelector('.mat-mdc-dialog-container');
      await applyDeterministicStyles(accountsPage);
      await captureComponent(
        accountsPage.locator('.mat-mdc-dialog-container'),
        'disconnect-confirm-dialog.png'
      );
      await accountsPage.keyboard.press('Escape');
      await accountsPage.waitForSelector('.mat-mdc-dialog-container', { state: 'hidden' });
      await accountsPage.close();

      // Component: Rejected offline actions banner with retry/dismiss
      const rejectedActionsPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(rejectedActionsPage, {
        authenticated: true,
        rejectTransactionUpdate: true,
      });
      // Disable the real service worker so replay runs directly through the mocked API route
      await rejectedActionsPage.addInitScript(() => {
        try {
          delete (Navigator.prototype as unknown as Record<string, unknown>).serviceWorker;
          delete (navigator as unknown as Record<string, unknown>).serviceWorker;
        } catch {
          // Ignore if non-configurable
        }
      });
      await seedOfflineMutationQueue(rejectedActionsPage, baseUrl, [
        {
          url: '/api/bank/transactions/txn_2',
          method: 'PATCH',
          body: { category: 'Shopping' },
          headers: { 'Content-Type': 'application/json' },
        },
      ]);
      await rejectedActionsPage.goto(`${baseUrl}/accounts`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(rejectedActionsPage);
      await rejectedActionsPage.waitForSelector('.rejected-actions-banner');
      await captureComponent(
        rejectedActionsPage.locator('.rejected-actions-banner'),
        'offline-rejected-actions-banner.png'
      );
      await rejectedActionsPage.close();

      // Page: Bank Accounts Page (Empty state)
      const emptyAccountsPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(emptyAccountsPage, { authenticated: true, emptyData: true });
      await emptyAccountsPage.goto(`${baseUrl}/accounts`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(emptyAccountsPage);
      await emptyAccountsPage.waitForSelector('.bank-accounts');
      await capturePage(emptyAccountsPage, 'desktop', 'bank-accounts-page-empty.png');
      await emptyAccountsPage.close();

      // Page: Bank Accounts Page (Loading state)
      const loadingAccountsPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(loadingAccountsPage, { authenticated: true, holdEnrollments: true });
      await loadingAccountsPage.goto(`${baseUrl}/accounts`, { waitUntil: 'domcontentloaded' });
      await applyDeterministicStyles(loadingAccountsPage);
      await loadingAccountsPage.waitForSelector('.loading-state-card');
      await capturePage(loadingAccountsPage, 'desktop', 'bank-accounts-page-loading.png');
      await loadingAccountsPage.close();

      // Page: Bank Accounts Page (Institution load error state)
      const errorAccountsPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(errorAccountsPage, {
        authenticated: true,
        enrollmentsStatus: 503,
        enrollmentsErrorMessage: 'We could not load your connected institutions. Please try again.',
      });
      await errorAccountsPage.goto(`${baseUrl}/accounts`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(errorAccountsPage);
      await errorAccountsPage.waitForSelector('.load-error-card');
      await capturePage(errorAccountsPage, 'desktop', 'bank-accounts-page-load-error.png');
      await errorAccountsPage.close();

      // Page: Bank Accounts Page (Bank connection config unavailable)
      const configErrorAccountsPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(configErrorAccountsPage, { authenticated: true, configStatus: 503 });
      await configErrorAccountsPage.goto(`${baseUrl}/accounts`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(configErrorAccountsPage);
      await configErrorAccountsPage.waitForSelector('.bank-config-error');
      await capturePage(configErrorAccountsPage, 'desktop', 'bank-accounts-page-config-error.png');
      await configErrorAccountsPage.close();

      // 4. Profile Page & Email Linking Components
      const profilePage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(profilePage, {
        authenticated: true,
        profileEmail: 'alex@budgetapp.local',
      });
      await profilePage.goto(`${baseUrl}/profile`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(profilePage);
      await profilePage.waitForSelector('.profile-card');

      // Component: Profile Card
      await captureComponent(profilePage.locator('.profile-card'), 'profile-card-unlinked.png');

      // Component: Profile Passkey Card (Not set up / Add Passkey)
      await captureComponent(
        profilePage.locator('.passkey-card:not(.push-card)'),
        'profile-passkey-card.png'
      );

      // Component: Profile Push Notifications Card
      await captureComponent(profilePage.locator('.push-card'), 'profile-push-card.png');

      // Page: Profile Page (scroll back to top so sticky toolbar stays aligned)
      await profilePage.evaluate(() => window.scrollTo(0, 0));
      await capturePage(profilePage, 'desktop', 'profile-page.png');

      // Component: Profile Push Notifications Card when server VAPID keys are missing
      // (TDD: fails until PushNotificationService.fetchServerPushState() is implemented)
      const unconfiguredPushPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(unconfiguredPushPage, {
        authenticated: true,
        profileEmail: 'alex@budgetapp.local',
        pushConfigured: false,
      });
      await unconfiguredPushPage.goto(`${baseUrl}/profile`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(unconfiguredPushPage);
      await unconfiguredPushPage.waitForSelector('.push-config-banner', { timeout: 5000 });
      const enableDisabled = await unconfiguredPushPage.locator('.btn-enable-push').isDisabled();
      if (!enableDisabled) {
        throw new Error('Expected .btn-enable-push to be disabled when pushConfigured=false');
      }
      await captureComponent(
        unconfiguredPushPage.locator('.push-card'),
        'profile-push-card-unconfigured.png'
      );
      await unconfiguredPushPage.close();

      // Profile Page with Passkey Enabled (Delete Passkey button)
      const profileWithPasskeyPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(profileWithPasskeyPage, {
        authenticated: true,
        profileEmail: 'alex@budgetapp.local',
        hasPasskey: true,
      });
      await profileWithPasskeyPage.goto(`${baseUrl}/profile`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(profileWithPasskeyPage);
      await profileWithPasskeyPage.waitForSelector('.btn-delete-passkey');
      await capturePage(profileWithPasskeyPage, 'desktop', 'profile-page-with-passkey.png');

      // Dialog: Confirm delete passkey
      await profileWithPasskeyPage.click('.btn-delete-passkey');
      await profileWithPasskeyPage.waitForSelector('.mat-mdc-dialog-container');
      await applyDeterministicStyles(profileWithPasskeyPage);
      await captureComponent(
        profileWithPasskeyPage.locator('.mat-mdc-dialog-container'),
        'profile-delete-passkey-dialog.png'
      );
      await profileWithPasskeyPage.close();

      // Open Email Verification Card
      await profilePage.click('.btn-edit-email');
      await profilePage.waitForSelector('.link-card');

      // Component: Profile Email Verification Card (Invalid email validation error)
      await profilePage.fill('input[name="newEmail"]', 'invalid-email');
      await profilePage.locator('input[name="newEmail"]').blur();
      await profilePage.waitForSelector('.link-card mat-error');
      await profilePage.mouse.move(0, 0);
      await applyDeterministicStyles(profilePage);
      await captureComponent(
        profilePage.locator('.link-card'),
        'profile-email-verify-card-error.png'
      );

      await profilePage.fill('input[name="newEmail"]', 'alex@example.com');
      await applyDeterministicStyles(profilePage);

      // Component: Profile Email Verification Card
      await captureComponent(profilePage.locator('.link-card'), 'profile-email-verify-card.png');

      // Page: Profile Page with Email Verification Open
      await capturePage(profilePage, 'desktop', 'profile-page-link-email.png');

      // Open Phone Number Change Card
      await profilePage.click('.btn-edit-phone');
      await profilePage.waitForSelector('input[name="newPhone"]');

      // Component: Profile Phone Change Card (Invalid US phone validation error)
      await profilePage.fill('input[name="newPhone"]', '+442079460958');
      await profilePage.locator('input[name="newPhone"]').blur();
      await profilePage.waitForSelector('.link-card mat-error');
      await profilePage.mouse.move(0, 0);
      await applyDeterministicStyles(profilePage);
      await captureComponent(
        profilePage.locator('.link-card'),
        'profile-phone-verify-card-error.png'
      );

      await profilePage.fill('input[name="newPhone"]', '+15559876543');
      await applyDeterministicStyles(profilePage);

      // Component: Profile Phone Change Card
      await captureComponent(profilePage.locator('.link-card'), 'profile-phone-verify-card.png');

      // Page: Profile Page with Phone Change Open
      await capturePage(profilePage, 'desktop', 'profile-page-change-phone.png');
      await profilePage.close();

      // 5. LLM Chat Page & Chat Component
      const chatPage = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(chatPage, { authenticated: true });
      await chatPage.goto(`${baseUrl}/chat`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(chatPage);
      await chatPage.waitForSelector('.chat-card');
      await chatPage.fill('#chat-question-input', 'How should I budget?');
      await chatPage.click('.btn-send');
      await chatPage.waitForSelector('.context-card');
      await applyDeterministicStyles(chatPage);

      // Component: Chat Card
      await captureComponent(chatPage.locator('.chat-card'), 'chat-card.png');

      // Page: Chat Page
      await capturePage(chatPage, 'desktop', 'chat-page.png');
      await chatPage.close();

      // ----------------------------------------------------
      // Section B: Mobile Page Screenshots (390x844)
      // ----------------------------------------------------
      console.log(`📸 [${colorScheme}] Capturing mobile pages (390x844)...`);

      // Mobile Login
      const mobileLoginPage = await browser.newPage({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(mobileLoginPage, { authenticated: false });
      await mobileLoginPage.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(mobileLoginPage);
      await mobileLoginPage.waitForSelector('.login .card');
      await capturePage(mobileLoginPage, 'mobile', 'login-page.png');

      // Mobile Sign Up Page
      await mobileLoginPage.fill('#phone', '+15559990001');
      await mobileLoginPage.click('button[type="submit"]');
      await mobileLoginPage.waitForSelector('#otp');
      await mobileLoginPage.fill('#otp', '123456');
      await mobileLoginPage.click('button[type="submit"]');
      await mobileLoginPage.waitForURL('**/signup');
      await mobileLoginPage.waitForSelector('#firstName');
      await applyDeterministicStyles(mobileLoginPage);
      await capturePage(mobileLoginPage, 'mobile', 'signup-page.png');
      await mobileLoginPage.close();

      // Mobile Dashboard, Bank Accounts, Profile, and Chat
      const mobilePage = await browser.newPage({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        timezoneId: 'America/New_York',
        locale: 'en-US',
      });
      await setupApiMockRoutes(mobilePage, { authenticated: true });

      await mobilePage.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(mobilePage);
      await mobilePage.waitForSelector('.net-worth-card');
      await capturePage(mobilePage, 'mobile', 'dashboard-page.png');

      await mobilePage.goto(`${baseUrl}/budgets`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(mobilePage);
      await mobilePage.waitForSelector('.hero-card');
      await capturePage(mobilePage, 'mobile', 'budgets-page.png');

      // Mobile expanded hamburger menu
      await mobilePage.click('.btn-mobile-menu');
      await mobilePage.waitForSelector('#mobile-nav-menu');
      await applyDeterministicStyles(mobilePage);
      await capturePage(mobilePage, 'mobile', 'mobile-nav-menu.png');
      await mobilePage.click('.btn-mobile-menu');
      await mobilePage.waitForSelector('#mobile-nav-menu', { state: 'hidden' });

      await mobilePage.goto(`${baseUrl}/accounts`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(mobilePage);
      await mobilePage.waitForSelector('.enrollment-card');
      await capturePage(mobilePage, 'mobile', 'bank-accounts-page.png');

      await mobilePage.goto(`${baseUrl}/profile`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(mobilePage);
      await mobilePage.waitForSelector('.profile-card');
      await capturePage(mobilePage, 'mobile', 'profile-page.png');

      await mobilePage.goto(`${baseUrl}/chat`, { waitUntil: 'networkidle' });
      await applyDeterministicStyles(mobilePage);
      await mobilePage.waitForSelector('.chat-card');
      await capturePage(mobilePage, 'mobile', 'chat-page.png');

      await mobilePage.close();
    }
  } finally {
    browser.newPage = originalNewPage;
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log(`\n🎉 Successfully captured ${savedFiles.length} screenshots!`);
  return savedFiles;
}

if (require.main === module) {
  generateScreenshots()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('❌ Failed to generate screenshots:', err);
      process.exit(1);
    });
}

export = { generateScreenshots };
