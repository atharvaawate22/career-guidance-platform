import Redis from 'ioredis';
import type { RedisReply } from 'rate-limit-redis';
import logger from '../utils/logger';

let redis: Redis | null = null;

/**
 * Redis is a cache and a rate-limit counter here, never the source of truth,
 * so a slow Redis must cost a request a few hundred ms at most, not seconds.
 * Without these, ioredis waits 10 s to connect and has no per-command limit,
 * so a stalled Redis would hold every cached route (and every rate-limited
 * one) until the TCP connection gave up. On timeout the command rejects;
 * cacheGet/cacheSet swallow that (cache miss) and the rate limiters fail
 * open (passOnStoreError).
 */
export const REDIS_CONNECT_TIMEOUT_MS = Number(process.env.REDIS_CONNECT_TIMEOUT_MS || '500');
export const REDIS_COMMAND_TIMEOUT_MS = Number(process.env.REDIS_COMMAND_TIMEOUT_MS || '500');

export function getRedis(): Redis | null {
  if (!process.env.REDIS_URL) return null;
  if (!redis) {
    redis = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      lazyConnect: true,
      connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
      commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
    });
    redis.on('error', (err) => {
      logger.error('[redis] connection error', { message: err.message });
    });
  }
  return redis;
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  const client = getRedis();
  if (!client) return null;
  try {
    const val = await client.get(key);
    return val ? (JSON.parse(val) as T) : null;
  } catch {
    return null;
  }
}

export async function cacheSet(
  key: string,
  value: unknown,
  ttlSeconds = 3600,
): Promise<void> {
  const client = getRedis();
  if (!client) return;
  try {
    await client.setex(key, ttlSeconds, JSON.stringify(value));
  } catch {
    // Cache failure must never break the request.
  }
}

/**
 * Raw-bytes variants for values that are already serialized (e.g. a full JSON
 * response body). No JSON.parse/stringify and no UTF-8 decode on the way
 * through: the bytes Redis returns are the bytes that get sent.
 */
export async function cacheGetBuffer(key: string): Promise<Buffer | null> {
  const client = getRedis();
  if (!client) return null;
  try {
    return await client.getBuffer(key);
  } catch {
    return null;
  }
}

/** Raw string get/set: for values that are already JSON text. */
export async function cacheGetString(key: string): Promise<string | null> {
  const client = getRedis();
  if (!client) return null;
  try {
    return await client.get(key);
  } catch {
    return null;
  }
}

export async function cacheSetString(
  key: string,
  value: string,
  ttlSeconds: number,
): Promise<void> {
  const client = getRedis();
  if (!client) return;
  try {
    await client.setex(key, ttlSeconds, value);
  } catch {
    // Cache failure must never break the request.
  }
}

export async function cacheSetBuffer(
  key: string,
  value: Buffer,
  ttlSeconds: number,
): Promise<void> {
  const client = getRedis();
  if (!client) return;
  try {
    await client.setex(key, ttlSeconds, value);
  } catch {
    // Cache failure must never break the request.
  }
}

/**
 * Delete all keys matching a glob pattern.
 *
 * Uses SCAN (O(1) per iteration) instead of KEYS (O(N) blocking) so that
 * large keyspaces do not block the Redis event loop in production.
 */
export async function cacheDelete(pattern: string): Promise<void> {
  const client = getRedis();
  if (!client) return;
  try {
    let cursor = '0';
    do {
      const [nextCursor, keys] = await client.scan(
        cursor,
        'MATCH',
        pattern,
        'COUNT',
        100,
      );
      cursor = nextCursor;
      if (keys.length > 0) {
        await client.del(...keys);
      }
    } while (cursor !== '0');
  } catch (error) {
    // Cache failure must never break the request.
    logger.warn('[redis] cacheDelete failed for pattern', { pattern, error });
  }
}

/**
 * Returns a sendCommand-compatible store object for rate-limit-redis so that
 * rate limiters across all PM2 cluster workers share a single Redis counter.
 *
 * Returns undefined when Redis is not configured, allowing rate limiters to
 * fall back to the default in-memory store gracefully (dev / no-Redis envs).
 */
export function createRedisStore():
  | { sendCommand: (...args: string[]) => Promise<RedisReply> }
  | undefined {
  const client = getRedis();
  if (!client) return undefined;
  return {
    sendCommand: (...args: string[]) =>
      client.call(args[0], ...args.slice(1)) as Promise<RedisReply>,
  };
}
