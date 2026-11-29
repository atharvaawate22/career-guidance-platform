import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

// Simulate Redis going away after boot: the store's one-off SCRIPT LOAD at
// construction succeeded, but every later command (EVALSHA for the counter
// increment) rejects, as it does when Redis is down or the connection drops.
// SCRIPT LOAD resolves so the test doesn't trip over the store's own
// construction-time promise, which nothing awaits until the first request.
vi.mock('../src/config/redis', () => ({
  createRedisStore: () => ({
    sendCommand: (...args: string[]) =>
      args[0] === 'SCRIPT'
        ? Promise.resolve('fake-sha')
        : Promise.reject(new Error('Redis unavailable')),
  }),
  getRedis: () => null,
}));

import {
  createPublicGetLimiter,
  createPublicPostLimiter,
  predictorLimiter,
} from '../src/middleware/rateLimit';

function appWith(limiter: express.RequestHandler) {
  const app = express();
  app.use(limiter);
  app.all('/ok', (_req, res) => {
    res.json({ ok: true });
  });
  return app;
}

describe('rate limiters fail open when the Redis store errors', () => {
  it('lets a GET through instead of returning 500', async () => {
    const res = await request(appWith(createPublicGetLimiter(5, 60_000))).get('/ok');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('lets a POST through instead of returning 500', async () => {
    const res = await request(appWith(createPublicPostLimiter(5, 60_000))).post('/ok');
    expect(res.status).toBe(200);
  });

  it('applies to the named limiters too', async () => {
    const res = await request(appWith(predictorLimiter)).post('/ok');
    expect(res.status).toBe(200);
  });
});
