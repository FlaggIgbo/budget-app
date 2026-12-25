import { describe, it, afterEach } from 'node:test';
import assert = require('node:assert');
import llmService = require('../services/ai/llm.service');
import bankService = require('../services/banking/bank.service');
import storageService = require('../services/infrastructure/storage.service');

describe('LLM Financial Assistant Service (Ollama)', () => {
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

  it('resolves local and cloud Ollama defaults and respects overrides', () => {
    delete process.env.OLLAMA_API_KEY;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.OLLAMA_MODEL;
    assert.deepStrictEqual(llmService.resolveOllamaConfig(), {
      apiKey: '',
      baseUrl: 'http://localhost:11434',
      model: 'lfm3',
    });

    process.env.OLLAMA_API_KEY = 'test-ollama-key';
    assert.deepStrictEqual(llmService.resolveOllamaConfig(), {
      apiKey: 'test-ollama-key',
      baseUrl: 'https://ollama.com',
      model: 'gemma4',
    });

    process.env.OLLAMA_BASE_URL = 'https://custom.ollama.example/';
    process.env.OLLAMA_MODEL = 'gemma4:31b';
    assert.deepStrictEqual(llmService.resolveOllamaConfig(), {
      apiKey: 'test-ollama-key',
      baseUrl: 'https://custom.ollama.example',
      model: 'gemma4:31b',
    });
  });

  it('returns deterministic stub response in production when OLLAMA_API_KEY and OLLAMA_BASE_URL are unset', async () => {
    process.env.ENV = 'production';
    delete process.env.OLLAMA_API_KEY;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.OLLAMA_MODEL;
    stubFinancialContext();

    const res = await llmService.askFinancialAssistant('user-1', 'How should I budget?');
    assert.strictEqual(res.todo, true);
    assert.strictEqual(res.ollamaConfigured, false);
    assert.strictEqual(res.model, 'lfm3');
    assert.strictEqual(res.contextSummary.netWorth, 14850.75);
    assert.ok(res.reply.includes('$14850.75'));
    assert.ok(res.reply.includes('How should I budget?'));
  });

  it('calls Ollama Cloud /api/chat in production when OLLAMA_API_KEY is set', async () => {
    process.env.ENV = 'production';
    process.env.OLLAMA_API_KEY = 'test-ollama-cloud-key';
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
          message: { content: 'Your net worth is $14,850.75 and rent is your top expense.' },
          prompt_eval_count: 120,
          eval_count: 24,
        }),
      } as any;
    }) as typeof fetch;

    const res = await llmService.askFinancialAssistant('user-1', 'Where is my money going?', [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello! How can I help?' },
    ]);

    assert.strictEqual(capturedUrl, 'https://ollama.com/api/chat');
    assert.strictEqual(capturedHeaders.Authorization, 'Bearer test-ollama-cloud-key');
    assert.strictEqual(capturedBody.model, 'gemma4');
    assert.strictEqual(capturedBody.messages[0].role, 'system');
    assert.ok(capturedBody.messages[0].content.includes('14850.75'));
    assert.deepStrictEqual(capturedBody.messages.slice(1), [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello! How can I help?' },
      { role: 'user', content: 'Where is my money going?' },
    ]);

    assert.strictEqual(res.todo, false);
    assert.strictEqual(res.ollamaConfigured, true);
    assert.strictEqual(res.provider, 'ollama');
    assert.strictEqual(res.model, 'gemma4');
    assert.strictEqual(res.historyLength, 2);
    assert.strictEqual(res.reply, 'Your net worth is $14,850.75 and rent is your top expense.');
  });

  it('returns an error result when Ollama API responds with non-2xx status', async () => {
    process.env.ENV = 'production';
    process.env.OLLAMA_API_KEY = 'test-ollama-cloud-key';
    stubFinancialContext();

    globalThis.fetch = (async () =>
      ({
        ok: false,
        status: 429,
        json: async () => ({
          error: 'Quota exceeded',
        }),
      }) as any) as typeof fetch;

    const res = await llmService.askFinancialAssistant('user-1', 'Can I afford a vacation?');
    assert.strictEqual(res.status, 429);
    assert.ok(res.error?.includes('Quota exceeded'));
    assert.ok(!res.error?.includes('test-ollama-cloud-key'));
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
});
