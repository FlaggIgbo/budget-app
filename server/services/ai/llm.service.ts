import { randomUUID } from 'crypto';
import type { ServiceResult } from '../../types';
import envConfigModule = require('../../config/env.config');
const { getEnvConfig } = envConfigModule;
import bankService = require('../banking/bank.service');
import storageService = require('../infrastructure/storage.service');
import posthogErrors = require('../infrastructure/posthog-errors.service');
import posthogAi = require('../infrastructure/posthog-ai.service');

// ============================================================================
// LLM FINANCIAL ASSISTANT SERVICE (OLLAMA)
// Answers user questions about their finances (e.g., "How should I budget?")
// using structured PostgreSQL data (accounts, balances, transactions) and
// native `fetch()` against the Ollama `/api/chat` REST API (local Ollama in
// development, Ollama Cloud via OLLAMA_API_KEY in production/lower envs).
// TODO: re-enable bank statements from MinIO / Cloudflare R2 once statement
// contents are parsed and passed to the LLM.
// ============================================================================

const DEFAULT_LOCAL_OLLAMA_URL = 'http://localhost:11434';
const DEFAULT_CLOUD_OLLAMA_URL = 'https://ollama.com';
const DEFAULT_LOCAL_OLLAMA_MODEL = 'lfm3';
const DEFAULT_CLOUD_OLLAMA_MODEL = 'gemma4';
const MAX_HISTORY_TURNS = 10;
const OLLAMA_TIMEOUT_MS = 30000;

interface ConversationTurn {
  role?: string;
  content?: string;
}

interface OllamaUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
}

interface OllamaResult {
  reply?: string;
  error?: string;
  status?: number;
  httpStatus?: number;
  usageMetadata?: OllamaUsageMetadata;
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
): Promise<OllamaResult> {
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
    signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
  });

  const data = (await response.json().catch(() => null)) as Record<string, any> | null;
  const usageMetadata: OllamaUsageMetadata | undefined =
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

// Ask the Ollama-powered financial assistant (Ollama Cloud in prod, local Ollama in dev) a question about the user's finances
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
    const { isProduction, ollamaBaseUrl } = getEnvConfig();
    const ollamaCfg = resolveOllamaConfig();
    const model = ollamaCfg.model;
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
      ollamaConfigured: false,
      model,
      question: trimmedQuestion,
      reply:
        // TODO: re-enable statement mention once bank statement contents are passed to the LLM
        // `[LLM Assistant Stub] Based on your PostgreSQL & ${context.storageProvider.toUpperCase()} statement data: ` +
        `[LLM Assistant Stub] Based on your PostgreSQL account and transaction data: ` +
        `your current net worth is $${netWorthVal.toFixed(2)}, with $${monthlyIncome.toFixed(2)} in monthly income ` +
        `and $${monthlyExpenses.toFixed(2)} in monthly expenses (top spending category: ${topCategory}). ` +
        `Configure OLLAMA_API_KEY (production) or local Ollama (development) to enable live AI responses for: "${trimmedQuestion}"`,
      contextSummary,
      historyLength,
    });

    // In production, require OLLAMA_API_KEY (or an explicit OLLAMA_BASE_URL); otherwise return deterministic stub
    if (isProduction && !ollamaCfg.apiKey && !ollamaBaseUrl) {
      return buildStubResponse();
    }

    const systemInstruction = buildSystemInstruction(context);
    const traceId = randomUUID();
    const sessionId = `financial-assistant-${userId}`;
    const startedAt = Date.now();
    const provider = 'ollama' as const;
    const ollamaMessages = buildOllamaMessages(
      systemInstruction,
      trimmedQuestion,
      conversationHistory
    );

    let llmResult: OllamaResult;
    try {
      llmResult = await callOllamaChat(ollamaCfg.baseUrl, ollamaCfg.apiKey, model, ollamaMessages);
    } catch (err) {
      posthogAi.captureAiGeneration({
        distinctId: userId,
        traceId,
        sessionId,
        provider,
        model,
        input: ollamaMessages,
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
      input: ollamaMessages,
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
        action: 'callOllamaChat',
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
      ollamaConfigured: true,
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
  DEFAULT_LOCAL_OLLAMA_MODEL,
  DEFAULT_CLOUD_OLLAMA_MODEL,
  resolveOllamaConfig,
  gatherUserFinancialContext,
  buildSystemInstruction,
  buildOllamaMessages,
  askFinancialAssistant,
};
