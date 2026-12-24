import { describe, it, afterEach } from 'node:test';
import assert = require('node:assert');
import llmService = require('../services/ai/llm.service');
import bankService = require('../services/banking/bank.service');
import storageService = require('../services/infrastructure/storage.service');

describe('LLM Financial Assistant Service (Gemini 2.5 Flash)', () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  const originalGeminiModel = process.env.GEMINI_MODEL;
  const originalEnv = process.env.ENV;
  const originalOllamaKey = process.env.OLLAMA_API_KEY;
  const originalOllamaUrl = process.env.OLLAMA_BASE_URL;
  const originalOllamaModel = process.env.OLLAMA_MODEL;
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
    if (originalOllamaKey === undefined) {
      delete process.env.OLLAMA_API_KEY;
    } else {
      process.env.OLLAMA_API_KEY = originalOllamaKey;
    }
    if (originalOllamaUrl === undefined) {
      delete process.env.OLLAMA_BASE_URL;
    } else {
      process.env.OLLAMA_BASE_URL = originalOllamaUrl;
    }
    if (originalOllamaModel === undefined) {
      delete process.env.OLLAMA_MODEL;
    } else {
      process.env.OLLAMA_MODEL = originalOllamaModel;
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

  it('returns deterministic stub response in production when GEMINI_API_KEY is unset', async () => {
    process.env.ENV = 'production';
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

  it('calls Gemini 2.5 Flash REST API in production when GEMINI_API_KEY is set', async () => {
    process.env.ENV = 'production';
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
    process.env.ENV = 'production';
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

  it('routes local development to local Ollama (lfm3) and lower envs with OLLAMA_API_KEY to Ollama Cloud (gemma4)', async () => {
    process.env.ENV = 'development';
    delete process.env.OLLAMA_API_KEY;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.OLLAMA_MODEL;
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
          message: { content: 'Local Ollama lfm3 response.' },
          prompt_eval_count: 10,
          eval_count: 5,
        }),
      } as any;
    }) as typeof fetch;

    const localRes = await llmService.askFinancialAssistant('user-1', 'How is my budget?');
    assert.strictEqual(capturedUrl, 'http://localhost:11434/api/chat');
    assert.strictEqual(capturedHeaders.Authorization, undefined);
    assert.strictEqual(capturedBody.model, 'lfm3');
    assert.strictEqual(localRes.model, 'lfm3');
    assert.strictEqual(localRes.provider, 'ollama');
    assert.strictEqual(localRes.reply, 'Local Ollama lfm3 response.');

    process.env.ENV = 'preview';
    process.env.OLLAMA_API_KEY = 'test-ollama-cloud-key';
    const cloudRes = await llmService.askFinancialAssistant('user-1', 'How is my budget?');
    assert.strictEqual(capturedUrl, 'https://ollama.com/api/chat');
    assert.strictEqual(capturedHeaders.Authorization, 'Bearer test-ollama-cloud-key');
    assert.strictEqual(capturedBody.model, 'gemma4');
    assert.strictEqual(cloudRes.model, 'gemma4');
    assert.strictEqual(cloudRes.provider, 'ollama');
  });

  it('omits statementsCount and storageProvider from LLM system instruction', () => {
    const instruction = llmService.buildSystemInstruction({
      netWorth: { netWorth: 1000, totalAssets: 1000, totalLiabilities: 0, accounts: [] },
      dashboardSummary: {
        quickStats: {},
        spendingByCategory: [],
        incomeVsExpenses: [],
        recentTransactions: [],
      },
      statements: [{ key: 'user-1/jan.pdf' }],
      storageProvider: 'r2',
    });
    assert.ok(!instruction.includes('statementsCount'));
    assert.ok(!instruction.includes('storageProvider'));
  });
});
