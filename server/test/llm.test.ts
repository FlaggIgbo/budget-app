import { describe, it, afterEach } from 'node:test';
import assert = require('node:assert');
import llmService = require('../services/ai/llm.service');
import bankService = require('../services/banking/bank.service');
import storageService = require('../services/infrastructure/storage.service');

describe('LLM Financial Assistant Service (Gemini 2.5 Flash)', () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  const originalGeminiModel = process.env.GEMINI_MODEL;
  const originalEnv = process.env.ENV;
  const originalFetch = globalThis.fetch;
  const origGetNetWorth = bankService.getNetWorth;
  const origGetDashboardSummary = bankService.getDashboardSummary;
  const origListUserStatements = storageService.listUserStatements;

  function stubFinancialContext() {
    bankService.getNetWorth = async () => ({
      netWorth: 14850.75,
      totalAssets: 16250,
      totalLiabilities: 1399.25,
      accounts: [
        {
          name: 'Total Checking',
          institutionName: 'Chase',
          type: 'depository',
          subtype: 'checking',
          balance: 4250,
        },
      ],
    });
    bankService.getDashboardSummary = async () => ({
      quickStats: {
        thisMonthIncome: 6450,
        thisMonthExpenses: 3490.25,
        lastMonthIncome: 6200,
        lastMonthExpenses: 4120,
        ytdIncome: 18850,
        ytdExpenses: 11460.75,
        momIncomeChangePct: 4.03,
        momExpensesChangePct: -15.29,
      },
      incomeVsExpenses: [{ month: '2026-11', income: 6450, expenses: 3490.25 }],
      spendingByCategory: [{ category: 'Rent And Utilities', amount: 1850 }],
      recentTransactions: [
        {
          date: '2026-11-12',
          description: 'Avalon Communities Rent',
          amount: -1850,
          category: 'Rent And Utilities',
          accountName: 'Total Checking',
        },
      ],
    });
    storageService.listUserStatements = async () => ({
      todo: true,
      provider: 'minio',
      bucket: 'budget-statements',
      prefix: 'statements/user-1/',
      statements: [{ key: 'user-1/nov.pdf' }],
    });
  }

  afterEach(() => {
    if (originalGeminiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = originalGeminiKey;
    }
    if (originalGeminiModel === undefined) {
      delete process.env.GEMINI_MODEL;
    } else {
      process.env.GEMINI_MODEL = originalGeminiModel;
    }
    if (originalEnv === undefined) {
      delete process.env.ENV;
    } else {
      process.env.ENV = originalEnv;
    }
    globalThis.fetch = originalFetch;
    bankService.getNetWorth = origGetNetWorth;
    bankService.getDashboardSummary = origGetDashboardSummary;
    storageService.listUserStatements = origListUserStatements;
  });

  it('defaults to gemini-2.5-flash and respects GEMINI_MODEL override', () => {
    delete process.env.GEMINI_MODEL;
    process.env.ENV = 'development';
    assert.strictEqual(llmService.resolveGeminiModel(), 'gemini-2.5-flash');

    process.env.ENV = 'production';
    assert.strictEqual(llmService.resolveGeminiModel(), 'gemini-2.5-flash');

    process.env.GEMINI_MODEL = 'gemini-2.5-pro';
    assert.strictEqual(llmService.resolveGeminiModel(), 'gemini-2.5-pro');
  });

  it('returns deterministic stub response when GEMINI_API_KEY is unset', async () => {
    delete process.env.GEMINI_API_KEY;
    stubFinancialContext();

    const res = await llmService.askFinancialAssistant('user-1', 'How should I budget?');
    assert.strictEqual(res.todo, true);
    assert.strictEqual(res.geminiConfigured, false);
    assert.strictEqual(res.model, 'gemini-2.5-flash');
    assert.strictEqual(res.contextSummary.netWorth, 14850.75);
    assert.ok(res.reply.includes('$14850.75'));
    assert.ok(res.reply.includes('How should I budget?'));
  });

  it('calls Gemini 2.5 Flash REST API via native fetch when GEMINI_API_KEY is set', async () => {
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    delete process.env.GEMINI_MODEL;
    stubFinancialContext();

    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, any> = {};

    globalThis.fetch = (async (url: any, init: any) => {
      capturedUrl = String(url);
      capturedHeaders = init.headers;
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ text: 'Your net worth is $14,850.75 and rent is your top expense.' }],
              },
            },
          ],
        }),
      } as any;
    }) as typeof fetch;

    const res = await llmService.askFinancialAssistant('user-1', 'Where is my money going?', [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello! How can I help?' },
    ]);

    assert.strictEqual(
      capturedUrl,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'
    );
    assert.strictEqual(capturedHeaders['x-goog-api-key'], 'test-gemini-key');
    assert.ok(capturedBody.system_instruction.parts[0].text.includes('14850.75'));
    assert.deepStrictEqual(capturedBody.contents, [
      { role: 'user', parts: [{ text: 'Hi' }] },
      { role: 'model', parts: [{ text: 'Hello! How can I help?' }] },
      { role: 'user', parts: [{ text: 'Where is my money going?' }] },
    ]);

    assert.strictEqual(res.todo, false);
    assert.strictEqual(res.geminiConfigured, true);
    assert.strictEqual(res.model, 'gemini-2.5-flash');
    assert.strictEqual(res.historyLength, 2);
    assert.strictEqual(res.reply, 'Your net worth is $14,850.75 and rent is your top expense.');
  });

  it('returns an error result when Gemini API responds with non-2xx status', async () => {
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    stubFinancialContext();

    globalThis.fetch = (async () =>
      ({
        ok: false,
        status: 429,
        json: async () => ({
          error: { message: 'Quota exceeded' },
        }),
      }) as any) as typeof fetch;

    const res = await llmService.askFinancialAssistant('user-1', 'Can I afford a vacation?');
    assert.strictEqual(res.status, 429);
    assert.ok(res.error?.includes('Quota exceeded'));
    assert.ok(!res.error?.includes('test-gemini-key'));
  });
});
