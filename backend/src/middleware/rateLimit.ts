import crypto from 'node:crypto';
import rateLimit from 'express-rate-limit';
import RedisStore from 'rate-limit-redis';
import { createRedisStore } from '../config/redis';

/** Constant-time string compare for the internal proxy token (length-guarded). */
function safeTokenEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Single source of truth for rate limiting.
 *
 * Factory helpers build per-route limiters for public GET/POST endpoints, and
 * the named instances below are applied directly in their route modules. Each
 * limiter gets its own RedisStore so PM2 cluster workers share counters via
 * Redis; when Redis is not configured the limiters fall back to the default
 * in-memory store, so dev / no-Redis environments work without any config.
 *
 * Every limiter sets `passOnStoreError: true` (fail open): if Redis is
 * configured but unreachable or erroring, the request is let through
 * unlimited instead of failing with a 500. A Redis outage then degrades to
 * "no rate limiting" for its duration rather than taking down every route.
 */
function makeStore(): InstanceType<typeof RedisStore> | undefined {
  const redisStoreConfig = createRedisStore();
  if (!redisStoreConfig) return undefined;
  return new RedisStore(redisStoreConfig);
}

export function createPublicPostLimiter(maxRequests: number, windowMs: number) {
  return rateLimit({
    windowMs,
    max: maxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.method !== 'POST',
    store: makeStore(),
    passOnStoreError: true,
    message: {
      success: false,
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many requests. Please try again later.',
      },
    },
  });
}

export function createPublicGetLimiter(
  maxRequests: number,
  windowMs: number,
  options?: { proxyToken?: string },
) {
  const proxyToken = options?.proxyToken;
  return rateLimit({
    windowMs,
    max: maxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.method !== 'GET',
    // Behind our own Vercel edge proxy, cache-miss requests reach the origin
    // from Vercel's shared IP. When the proxy authenticates with the shared
    // INTERNAL_PROXY_TOKEN, key on the real visitor IP it forwards so the
    // per-IP cap stays per-user instead of collapsing onto Vercel's IP. Direct
    // (non-proxy) traffic always keys on the connection IP, so the forwarded
    // header cannot be spoofed to evade the limit. Falls back gracefully to the
    // connection IP when no token is configured.
    keyGenerator: (req) => {
      if (proxyToken) {
        const provided = req.get('x-internal-proxy-token');
        const realIp = req.get('x-real-client-ip');
        if (provided && realIp && safeTokenEqual(provided, proxyToken)) {
          return realIp;
        }
      }
      return req.ip ?? 'unknown';
    },
    store: makeStore(),
    passOnStoreError: true,
    message: {
      success: false,
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many requests. Please slow down.',
      },
    },
  });
}

export const predictorLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  store: makeStore(),
  passOnStoreError: true,
  message: {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many requests, please try again in a minute.',
    },
  },
});

export const bookingLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  store: makeStore(),
  passOnStoreError: true,
  message: {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many booking attempts, please try again later.',
    },
  },
});

export const chatbotLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  store: makeStore(),
  passOnStoreError: true,
  message: {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many messages, please slow down.',
    },
  },
});

/**
 * Every request to the WhatsApp webhook originates from Meta's own servers,
 * not the student's IP — an IP-keyed limiter (the default, used by every
 * other limiter here) would rate-limit "Meta" as a single caller rather than
 * any individual student. Key on the sender's WhatsApp number instead.
 * Requests with no extractable message (e.g. status-update webhooks) share
 * one generic bucket, which is fine since receiveMessage() already no-ops on
 * non-text messages.
 *
 * Unlike every other limiter here, this one must NOT return 429: Meta treats
 * any non-200 response as delivery failure and retries aggressively (see
 * whatsapp.controller.ts's comment on responding 200 immediately), so a 429
 * would make Meta retry the exact burst this limiter exists to throttle.
 * Acknowledge with 200 and silently drop the message instead.
 */
export const whatsappWebhookLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  store: makeStore(),
  passOnStoreError: true,
  keyGenerator: (req) => {
    const body = req.body as {
      entry?: Array<{ changes?: Array<{ value?: { messages?: Array<{ from?: string }> } }> }>;
    };
    const from = body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.from;
    return from ?? 'no-message';
  },
  handler: (_req, res) => {
    res.sendStatus(200);
  },
});

/**
 * Keyed by email rather than IP: many students share an IP (mobile carrier
 * CGNAT, campus/office wifi), so an IP-only limiter blocks a genuine
 * first-time submitter just because someone else on the same network
 * already used up the quota. Falls back to IP only when the request has no
 * usable email (malformed body), so it still can't be bypassed entirely.
 */
export const testimonialLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  store: makeStore(),
  passOnStoreError: true,
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    return email || req.ip || 'unknown';
  },
  message: {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many reviews submitted, please try again later.',
    },
  },
});

export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  store: makeStore(),
  passOnStoreError: true,
  message: {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many login attempts, please try again later.',
    },
  },
});
