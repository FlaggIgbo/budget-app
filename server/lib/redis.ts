import '../config/loadEnv';
import { Redis } from '@upstash/redis';

// ============================================================================
// UPSTASH REDIS REST CLIENT
// Uses UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN from .env / .env.local.
// ============================================================================

let cachedClient: Redis | null = null;

export function isUpstashRedisConfigured(): boolean {
  return Boolean(
    (process.env.UPSTASH_REDIS_REST_URL || '').trim() &&
    (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim()
  );
}

export function getUpstashRedis(): Redis {
  if (!cachedClient) {
    cachedClient = Redis.fromEnv();
  }
  return cachedClient;
}

export const redis: Redis | null = isUpstashRedisConfigured() ? getUpstashRedis() : null;
