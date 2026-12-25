import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

// Custom Metrics
const authDurationTrend = new Trend('auth_duration_ms');
const transactionFetchTrend = new Trend('transaction_fetch_duration_ms');
const dashboardSummaryTrend = new Trend('dashboard_summary_duration_ms');
const chatLatencyTrend = new Trend('chat_ai_duration_ms');
const errorRate = new Rate('failed_requests_rate');
const transactionSuccessCounter = new Counter('successful_transactions_fetched');

const IS_QUICK_RUN = Boolean(__ENV.K6_VUS || __ENV.K6_DURATION);

// Load Test Configuration Options
export const options = {
  scenarios: IS_QUICK_RUN
    ? {
        quick_benchmark: {
          executor: 'constant-vus',
          vus: Number(__ENV.K6_VUS || 10),
          duration: __ENV.K6_DURATION || '20s',
        },
      }
    : {
        // 1. Standard Load / Smoke Test
        standard_load: {
          executor: 'ramping-vus',
          startVUs: 0,
          stages: [
            { duration: '30s', target: 25 }, // Ramp up to 25 concurrent users
            { duration: '1m', target: 25 }, // Sustain load
            { duration: '15s', target: 0 }, // Graceful ramp down
          ],
          gracefulRampDown: '10s',
        },
        // 2. Stress / Spike Test (Uncomment when running spike tests)
        /*
        stress_test: {
          executor: 'ramping-vus',
          startVUs: 0,
          stages: [
            { duration: '20s', target: 80 },  // Fast spike to 80 VUs
            { duration: '40s', target: 80 },  // Hold peak
            { duration: '20s', target: 0 },   // Cool down
          ],
        },
        */
      },
  thresholds: {
    http_req_duration: ['p(95)<600', 'p(99)<1200'], // 95% under 600ms
    failed_requests_rate: ['rate<0.02'], // Error rate under 2%
    transaction_fetch_duration_ms: ['p(95)<400'], // Transaction queries under 400ms
    dashboard_summary_duration_ms: ['p(95)<400'], // Dashboard summary queries under 400ms
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:4000';
const TEST_PHONE = __ENV.TEST_PHONE || '+15551234567';
const TEST_OTP = __ENV.TEST_OTP || '123456';
const INCLUDE_CHAT = __ENV.INCLUDE_CHAT === 'true';

// Setup function: pre-authenticates sandbox user via OTP and captures the HTTP-only session cookie
export function setup() {
  console.log(`Initializing Budget App k6 load test on ${BASE_URL}...`);
  const jsonHeaders = { 'Content-Type': 'application/json' };

  const start = Date.now();
  http.post(`${BASE_URL}/api/otp/request`, JSON.stringify({ phone: TEST_PHONE }), {
    headers: jsonHeaders,
  });

  const verifyRes = http.post(
    `${BASE_URL}/api/otp/verify`,
    JSON.stringify({ phone: TEST_PHONE, code: TEST_OTP }),
    { headers: jsonHeaders }
  );
  authDurationTrend.add(Date.now() - start);

  const sessionCookies = verifyRes.cookies && verifyRes.cookies.session;
  const sessionCookie = sessionCookies && sessionCookies.length > 0 ? sessionCookies[0].value : '';

  if (!sessionCookie) {
    console.warn(
      `Warning: OTP verification returned status ${verifyRes.status} without a session cookie.`
    );
  }

  return { sessionCookie, startTime: new Date().toISOString() };
}

export default function (data) {
  const authHeaders = {
    'Content-Type': 'application/json',
    Cookie: `session=${data.sessionCookie}`,
  };

  group('Authentication & User Profile', () => {
    testFetchProfile(authHeaders);
  });

  group('Banking & Financial Aggregation', () => {
    testFetchAccounts(authHeaders);
    testFetchTransactions(authHeaders);
    testFetchDashboardSummary(authHeaders);
  });

  if (INCLUDE_CHAT) {
    group('AI Financial Assistant', () => {
      testAiChatPrompt(authHeaders);
    });
  }

  group('Chaos & Resilience Stubs', () => {
    testChaosExpiredSessionRecovery();
  });

  sleep(0.2); // Inter-request pacing
}

// ---------------------------------------------------------------------------
// Load Test Functions
// ---------------------------------------------------------------------------

export function testFetchProfile(headers) {
  const res = http.get(`${BASE_URL}/api/profile`, { headers });

  const success = check(res, {
    'profile status is 200': (r) => r.status === 200,
  });
  errorRate.add(!success);
}

export function testFetchAccounts(headers) {
  const res = http.get(`${BASE_URL}/api/bank/accounts`, { headers });

  const success = check(res, {
    'accounts status is 200': (r) => r.status === 200,
  });
  errorRate.add(!success);
}

export function testFetchTransactions(headers) {
  const start = Date.now();
  const res = http.get(`${BASE_URL}/api/bank/transactions?limit=50`, { headers });
  transactionFetchTrend.add(Date.now() - start);

  const success = check(res, {
    'transactions status is 200': (r) => r.status === 200,
  });

  if (success && res.status === 200) transactionSuccessCounter.add(1);
  errorRate.add(!success);
}

export function testFetchDashboardSummary(headers) {
  const start = Date.now();
  const res = http.get(`${BASE_URL}/api/bank/dashboard-summary?months=3`, { headers });
  dashboardSummaryTrend.add(Date.now() - start);

  const success = check(res, {
    'dashboard summary status is 200': (r) => r.status === 200,
  });
  errorRate.add(!success);
}

export function testAiChatPrompt(headers) {
  const payload = JSON.stringify({
    message: 'What was my highest expense category this month?',
  });

  const start = Date.now();
  const res = http.post(`${BASE_URL}/api/chat`, payload, { headers });
  chatLatencyTrend.add(Date.now() - start);

  check(res, {
    'chat responded': (r) => r.status === 200 || r.status === 429,
  });
}

// ---------------------------------------------------------------------------
// Chaos & Fault Injection Functions
// ---------------------------------------------------------------------------

export function testChaosExpiredSessionRecovery() {
  const emptyJar = new http.CookieJar();
  const res = http.get(`${BASE_URL}/api/profile`, {
    jar: emptyJar,
    headers: {
      'Content-Type': 'application/json',
      Cookie: 'session=expired_or_corrupt_session_token',
    },
  });
  const success = check(res, {
    'clean 401 returned on invalid session cookie': (r) => r.status === 401,
  });
  errorRate.add(!success);
}

// Teardown function: runs after load test completes
export function teardown(data) {
  console.log(`Budget App load test finished. Started at: ${data.startTime}`);
}
