import { rateLimit, MemoryStore, ipKeyGenerator, MINUTE, DAY } from 'express-rate-limit';
import envConfigModule = require('../config/env.config');
const { shouldEnforceRateLimits } = envConfigModule;

const otpIpStore = new MemoryStore();
const chatMinuteStore = new MemoryStore();
const chatDailyStore = new MemoryStore();

function skipInNonProd(): boolean {
  return !shouldEnforceRateLimits();
}

function computeRetryAfterSeconds(req, fallbackMs: number): number {
  const resetTime = req.rateLimit?.resetTime;
  if (resetTime instanceof Date) {
    const remaining = Math.ceil((resetTime.getTime() - Date.now()) / 1000);
    if (remaining > 0) {
      return remaining;
    }
  }
  return Math.ceil(fallbackMs / 1000);
}

function getChatUserKey(req): string {
  if (req.user?.id) {
    return `user:${req.user.id}`;
  }
  return ipKeyGenerator(req.ip || req.socket?.remoteAddress || '');
}

// Per-IP rate limiter for OTP code requests (10 requests per 15 minutes per client IP)
const OTP_IP_WINDOW_MS = 15 * MINUTE;
const otpIpRateLimiter = rateLimit({
  windowMs: OTP_IP_WINDOW_MS,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  store: otpIpStore,
  skip: skipInNonProd,
  handler: (req, res) => {
    res.setHeader('Retry-After', String(computeRetryAfterSeconds(req, OTP_IP_WINDOW_MS)));
    res.status(429).json({
      error: 'Too many verification code requests from this IP address. Please try again later.',
    });
  },
});

// Dual per-user rate limiters for AI chat: 5 messages/minute and 50 messages/24 hours
const CHAT_MINUTE_WINDOW_MS = MINUTE;
const chatMinuteRateLimiter = rateLimit({
  windowMs: CHAT_MINUTE_WINDOW_MS,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  store: chatMinuteStore,
  keyGenerator: getChatUserKey,
  skip: skipInNonProd,
  handler: (req, res) => {
    res.setHeader('Retry-After', String(computeRetryAfterSeconds(req, CHAT_MINUTE_WINDOW_MS)));
    res.status(429).json({
      error: 'Too many chat messages. Please wait a minute before sending another message.',
    });
  },
});

const CHAT_DAILY_WINDOW_MS = DAY;
const chatDailyRateLimiter = rateLimit({
  windowMs: CHAT_DAILY_WINDOW_MS,
  limit: 50,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  store: chatDailyStore,
  keyGenerator: getChatUserKey,
  skip: skipInNonProd,
  handler: (req, res) => {
    res.setHeader('Retry-After', String(computeRetryAfterSeconds(req, CHAT_DAILY_WINDOW_MS)));
    res.status(429).json({
      error: 'Daily chat limit reached (50 messages per 24 hours). Please try again tomorrow.',
    });
  },
});

async function resetChatMinuteRateLimiter(): Promise<void> {
  await chatMinuteStore.resetAll();
}

async function resetRateLimiters(): Promise<void> {
  await Promise.all([otpIpStore.resetAll(), chatMinuteStore.resetAll(), chatDailyStore.resetAll()]);
}

export = {
  otpIpRateLimiter,
  chatMinuteRateLimiter,
  chatDailyRateLimiter,
  resetChatMinuteRateLimiter,
  resetRateLimiters,
};
