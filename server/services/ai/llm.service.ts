import { randomUUID } from 'crypto';
import type { ServiceResult } from '../../types';
import envConfigModule = require('../../config/env.config');
const { getEnvConfig } = envConfigModule;
import bankService = require('../banking/bank.service');
import storageService = require('../infrastructure/storage.service');
import posthogErrors = require('../infrastructure/posthog-errors.service');
import posthogAi = require('../infrastructure/posthog-ai.service');

// ============================================================================
// LLM FINANCIAL ASSISTANT SERVICE (GEMINI 2.5 FLASH)
// Answers user questions about their finances (e.g., "How should I budget?")
// using structured PostgreSQL data (accounts, balances, transactions) and
// native `fetch()` against the Gemini HTTPS REST API (no third-party AI SDK).
// TODO: re-enable bank statements from MinIO / Cloudflare R2 once statement
// contents are parsed and passed to the LLM.
// ============================================================================

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_LOCAL_OLLAMA_URL = 'http://localhost:11434';
const DEFAULT_CLOUD_OLLAMA_URL = 'https://ollama.com';
const DEFAULT_LOCAL_OLLAMA_MODEL = 'lfm3';
const DEFAULT_CLOUD_OLLAMA_MODEL = 'gemma4';
const MAX_HISTORY_TURNS = 10;
const GEMINI_TIMEOUT_MS = 30000;

interface ConversationTurn {
  role?: string;
  content?: string;
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: Array<{ text: string }>;
}

interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
}

interface GeminiResult {
  reply?: string;
  error?: string;
  status?: number;
  httpStatus?: number;
  usageMetadata?: GeminiUsageMetadata;
}

// TODO: Consider upgrading to a higher-capability Gemini model (e.g., gemini-2.5-pro)
// for production once latency, cost, and answer-quality benchmarks are evaluated.
function selectProductionGeminiModel(): string {
  // Stub: returns DEFAULT_GEMINI_MODEL until production model tiering is finalized.
  return DEFAULT_GEMINI_MODEL;
}

function resolveGeminiModel(): string {
  const override = (process.env.GEMINI_MODEL || '').trim();
  if (override) {
    return override;
  }

  const { isProduction } = getEnvConfig();
  return isProduction ? selectProductionGeminiModel() : DEFAULT_GEMINI_MODEL;
}

// Gather structured financial data from PostgreSQL and bank statements from MinIO / R2
async function gatherUserFinancialContext(userId) {
  const [netWorth, dashboardSummary, statementsInfo] = await Promise.all([
    bankService.getNetWorth(userId),
    bankService.getDashboardSummary(userId, 3),
    storageService.listUserStatements(userId),
  ]);

  return {
    netWorth,
    dashboardSummary,
    statements: statementsInfo.statements || [],
    storageProvider: statementsInfo.provider,
  };
}

function buildSystemInstruction(context: Record<string, any>): string {
  const netWorthVal = context.netWorth?.netWorth ?? 0;
  const totalAssets = context.netWorth?.totalAssets ?? 0;
  const totalLiabilities = context.netWorth?.totalLiabilities ?? 0;
  const accounts = Array.isArray(context.netWorth?.accounts) ? context.netWorth.accounts : [];
  const quickStats = context.dashboardSummary?.quickStats || {};
  const spendingByCategory = Array.isArray(context.dashboardSummary?.spendingByCategory)
    ? context.dashboardSummary.spendingByCategory
    : [];
  const incomeVsExpenses = Array.isArray(context.dashboardSummary?.incomeVsExpenses)
    ? context.dashboardSummary.incomeVsExpenses
    : [];
  const recentTransactions = Array.isArray(context.dashboardSummary?.recentTransactions)
    ? context.dashboardSummary.recentTransactions.slice(0, 15)
    : [];
  // TODO: re-enable once bank statement contents are passed to the LLM
  // const statements = Array.isArray(context.statements) ? context.statements : [];

  const financialSnapshot = {
    netWorth: {
      netWorth: netWorthVal,
      totalAssets,
      totalLiabilities,
      accounts: accounts.map((acct: Record<string, any>) => ({
        name: acct.name,
        institution: acct.institutionName,
        type: acct.subtype || acct.type,
        balance: acct.balance,
      })),
    },
    quickStats,
    incomeVsExpenses,
    spendingByCategory,
    recentTransactions: recentTransactions.map((txn: Record<string, any>) => ({
      date: txn.date,
      description: txn.description,
      amount: txn.amount,
      category: txn.category,
      account: txn.accountName,
    })),
    // TODO: re-enable once bank statement contents are passed to the LLM
    // statementsCount: statements.length,
    // storageProvider: context.storageProvider,
  };

  return [
    'You are a helpful, concise personal financial assistant inside Budget App.',
    'Answer the user using only the grounded financial snapshot below. Do not invent accounts, balances, or transactions.',
    'Give clear, practical budgeting and cash-flow advice with specific dollar figures from the snapshot when relevant.',
    'If the user asks for something not present in the snapshot, state what is missing briefly.',
    '',
    `User Financial Snapshot (JSON):`,
    JSON.stringify(financialSnapshot),
  ].join('\n');
}

function buildGeminiContents(
  trimmedQuestion: string,
  conversationHistory: ConversationTurn[] = []
): GeminiContent[] {
  const contents: GeminiContent[] = [];

  if (Array.isArray(conversationHistory)) {
    const recentTurns = conversationHistory.slice(-MAX_HISTORY_TURNS);
    for (const turn of recentTurns) {
      const text = typeof turn?.content === 'string' ? turn.content.trim() : '';
      if (!text) continue;
      contents.push({
        role: turn.role === 'assistant' || turn.role === 'model' ? 'model' : 'user',
        parts: [{ text }],
      });
    }
  }

  contents.push({
    role: 'user',
    parts: [{ text: trimmedQuestion }],
  });

  return contents;
}

async function callGeminiGenerateContent(
  apiKey: string,
  model: string,
  systemInstruction: string,
  contents: GeminiContent[]
): Promise<GeminiResult> {
  const endpoint = `${GEMINI_API_BASE_URL}/${encodeURIComponent(model)}:generateContent`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      system_instruction: {
        parts: [{ text: systemInstruction }],
      },
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 1024,
      },
    }),
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
  });

  const data = (await response.json().catch(() => null)) as Record<string, any> | null;
  const usageMetadata = data?.usageMetadata as GeminiUsageMetadata | undefined;

  if (!response.ok) {
    const providerMessage = data?.error?.message || `Gemini API returned HTTP ${response.status}`;
    return {
      error: `AI assistant request failed: ${providerMessage}`,
      status: response.status >= 500 ? 502 : response.status,
      httpStatus: response.status,
      usageMetadata,
    };
  }

  const parts = data?.candidates?.[0]?.content?.parts;
  const reply = Array.isArray(parts)
    ? parts
        .map((part: Record<string, any>) => (typeof part?.text === 'string' ? part.text : ''))
        .join('')
        .trim()
    : '';

  if (!reply) {
    return {
      error: 'AI assistant returned an empty response. Please try rephrasing your question.',
      status: 502,
      httpStatus: response.status,
      usageMetadata,
    };
  }

  return { reply, httpStatus: response.status, usageMetadata };
}

function resolveOllamaConfig() {
  const { ollamaApiKey, ollamaBaseUrl, ollamaModel } = getEnvConfig();
  if (ollamaApiKey) {
    return {
      apiKey: ollamaApiKey,
      baseUrl: ollamaBaseUrl || DEFAULT_CLOUD_OLLAMA_URL,
      model: ollamaModel || DEFAULT_CLOUD_OLLAMA_MODEL,
    };
  }
  return {
    apiKey: '',
    baseUrl: ollamaBaseUrl || DEFAULT_LOCAL_OLLAMA_URL,
    model: ollamaModel || DEFAULT_LOCAL_OLLAMA_MODEL,
  };
}

function buildOllamaMessages(
  systemInstruction: string,
  trimmedQuestion: string,
  conversationHistory: ConversationTurn[] = []
): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: systemInstruction },
  ];
  if (Array.isArray(conversationHistory)) {
    for (const turn of conversationHistory.slice(-MAX_HISTORY_TURNS)) {
      const content = typeof turn?.content === 'string' ? turn.content.trim() : '';
      if (!content) continue;
      messages.push({
        role: turn.role === 'assistant' || turn.role === 'model' ? 'assistant' : 'user',
        content,
      });
    }
  }
  messages.push({ role: 'user', content: trimmedQuestion });
  return messages;
}

async function callOllamaChat(
  baseUrl: string,
  apiKey: string,
  model: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
): Promise<GeminiResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const response = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages,
      stream: false,
      options: { temperature: 0.4, num_predict: 1024 },
    }),
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
  });

  const data = (await response.json().catch(() => null)) as Record<string, any> | null;
  const usageMetadata: GeminiUsageMetadata | undefined =
    data?.prompt_eval_count !== undefined || data?.eval_count !== undefined
      ? { promptTokenCount: data?.prompt_eval_count, candidatesTokenCount: data?.eval_count }
      : undefined;

  if (!response.ok) {
    const providerMessage = data?.error || `Ollama API returned HTTP ${response.status}`;
    return {
      error: `AI assistant request failed: ${providerMessage}`,
      status: response.status >= 500 ? 502 : response.status,
      httpStatus: response.status,
      usageMetadata,
    };
  }

  const reply = typeof data?.message?.content === 'string' ? data.message.content.trim() : '';
  if (!reply) {
    return {
      error: 'AI assistant returned an empty response. Please try rephrasing your question.',
      status: 502,
      httpStatus: response.status,
      usageMetadata,
    };
  }

  return { reply, httpStatus: response.status, usageMetadata };
}

// Ask the Gemini-powered financial assistant (prod) or Ollama (dev/lower envs) a question about the user's finances
async function askFinancialAssistant(
  userId,
  question,
  conversationHistory: ConversationTurn[] = []
): Promise<ServiceResult> {
  const trimmedQuestion = typeof question === 'string' ? question.trim() : '';
  if (!trimmedQuestion) {
    return { error: 'Question is required', status: 400 };
  }

  try {
    const { isProduction, geminiApiKey, ollamaBaseUrl } = getEnvConfig();
    const geminiModel = resolveGeminiModel();
    const ollamaCfg = resolveOllamaConfig();
    const model = isProduction ? geminiModel : ollamaCfg.model;
    const context = await gatherUserFinancialContext(userId);

    const netWorthVal = context.netWorth?.netWorth ?? 0;
    const monthlyIncome = context.dashboardSummary?.quickStats?.thisMonthIncome ?? 0;
    const monthlyExpenses = context.dashboardSummary?.quickStats?.thisMonthExpenses ?? 0;
    const topCategory =
      context.dashboardSummary?.spendingByCategory?.[0]?.category || 'None recorded yet';

    const contextSummary = {
      netWorth: netWorthVal,
      thisMonthIncome: monthlyIncome,
      thisMonthExpenses: monthlyExpenses,
      topCategory,
      statementsCount: context.statements.length,
      storageProvider: context.storageProvider,
    };

    const historyLength = Array.isArray(conversationHistory) ? conversationHistory.length : 0;

    const buildStubResponse = () => ({
      todo: true,
      geminiConfigured: false,
      model,
      question: trimmedQuestion,
      reply:
        // TODO: re-enable statement mention once bank statement contents are passed to the LLM
        // `[LLM Assistant Stub] Based on your PostgreSQL & ${context.storageProvider.toUpperCase()} statement data: ` +
        `[LLM Assistant Stub] Based on your PostgreSQL account and transaction data: ` +
        `your current net worth is $${netWorthVal.toFixed(2)}, with $${monthlyIncome.toFixed(2)} in monthly income ` +
        `and $${monthlyExpenses.toFixed(2)} in monthly expenses (top spending category: ${topCategory}). ` +
        `Configure GEMINI_API_KEY (production) or Ollama (local/lower envs) to enable live AI responses for: "${trimmedQuestion}"`,
      contextSummary,
      historyLength,
    });

    // In production, require GEMINI_API_KEY; otherwise return deterministic stub
    if (isProduction && !geminiApiKey) {
      return buildStubResponse();
    }

    const systemInstruction = buildSystemInstruction(context);
    const traceId = randomUUID();
    const sessionId = `financial-assistant-${userId}`;
    const startedAt = Date.now();
    const provider = isProduction ? ('gemini' as const) : ('ollama' as const);
    const contents = isProduction ? buildGeminiContents(trimmedQuestion, conversationHistory) : [];
    const ollamaMessages = isProduction
      ? []
      : buildOllamaMessages(systemInstruction, trimmedQuestion, conversationHistory);
    const input = isProduction
      ? [
          { role: 'system' as const, content: systemInstruction },
          ...contents.map((content) => ({
            role: content.role === 'model' ? ('assistant' as const) : ('user' as const),
            content: content.parts.map((part) => part.text).join(''),
          })),
        ]
      : ollamaMessages;

    let llmResult: GeminiResult;
    try {
      llmResult = isProduction
        ? await callGeminiGenerateContent(geminiApiKey, model, systemInstruction, contents)
        : await callOllamaChat(ollamaCfg.baseUrl, ollamaCfg.apiKey, model, ollamaMessages);
    } catch (err) {
      posthogAi.captureAiGeneration({
        distinctId: userId,
        traceId,
        sessionId,
        provider,
        model,
        input,
        latencySeconds: (Date.now() - startedAt) / 1000,
        error: err instanceof Error ? err.message : String(err),
      });
      // In local dev without OLLAMA_API_KEY or explicit OLLAMA_BASE_URL, fall back to stub if Docker Ollama is offline
      if (!isProduction && !ollamaCfg.apiKey && !ollamaBaseUrl) {
        return buildStubResponse();
      }
      throw err;
    }

    posthogAi.captureAiGeneration({
      distinctId: userId,
      traceId,
      sessionId,
      provider,
      model,
      input,
      output: llmResult.reply,
      inputTokens: llmResult.usageMetadata?.promptTokenCount,
      outputTokens: llmResult.usageMetadata?.candidatesTokenCount,
      latencySeconds: (Date.now() - startedAt) / 1000,
      httpStatus: llmResult.httpStatus,
      error: llmResult.error,
    });

    if (llmResult.error) {
      posthogErrors.captureMessage(llmResult.error, 'error', {
        service: 'llm.service',
        action: isProduction ? 'callGeminiGenerateContent' : 'callOllamaChat',
        model,
        userId,
        status: llmResult.status,
      });
      return {
        error: llmResult.error,
        status: llmResult.status || 502,
      };
    }

    return {
      todo: false,
      geminiConfigured: true,
      provider,
      model,
      question: trimmedQuestion,
      reply: llmResult.reply,
      contextSummary,
      historyLength,
    };
  } catch (err) {
    posthogErrors.captureException(err, {
      service: 'llm.service',
      action: 'askFinancialAssistant',
      userId,
    });
    throw err;
  }
}

export = {
  DEFAULT_GEMINI_MODEL,
  selectProductionGeminiModel,
  resolveGeminiModel,
  resolveOllamaConfig,
  gatherUserFinancialContext,
  buildSystemInstruction,
  buildGeminiContents,
  buildOllamaMessages,
  askFinancialAssistant,
};
