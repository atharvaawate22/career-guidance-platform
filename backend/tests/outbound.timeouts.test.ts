import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withTimeout, OUTBOUND_TIMEOUTS_MS } from '../src/utils/timeout';
import { applyServerTimeouts } from '../src/server';
import { REDIS_COMMAND_TIMEOUT_MS, REDIS_CONNECT_TIMEOUT_MS } from '../src/config/redis';
import { sendTextMessage } from '../src/modules/whatsapp/whatsapp.service';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;
});

describe('withTimeout', () => {
  it('resolves with the value and leaves no timer pending', async () => {
    vi.useFakeTimers();
    await expect(withTimeout(Promise.resolve(42), 1000, () => new Error('t'))).resolves.toBe(42);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the timer when the wrapped promise rejects', async () => {
    vi.useFakeTimers();
    await expect(
      withTimeout(Promise.reject(new Error('boom')), 1000, () => new Error('t')),
    ).rejects.toThrow('boom');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects with the timeout error when the promise is too slow', async () => {
    vi.useFakeTimers();
    const never = new Promise<number>(() => undefined);
    const raced = withTimeout(never, 1000, () => new Error('too slow'));
    const assertion = expect(raced).rejects.toThrow('too slow');
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });
});

describe('outbound fetch timeouts', () => {
  it('WhatsApp send passes an AbortSignal and treats an abort as a failed send', async () => {
    process.env.WHATSAPP_ACCESS_TOKEN = 'test-token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '123';
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(sendTextMessage('919999999999', 'hi')).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('defines a positive limit for every outbound call', () => {
    for (const ms of Object.values(OUTBOUND_TIMEOUTS_MS)) {
      expect(ms).toBeGreaterThan(0);
    }
  });
});

describe('Redis and HTTP server timeouts', () => {
  it('bounds Redis connect and command time to about 500 ms by default', () => {
    expect(REDIS_CONNECT_TIMEOUT_MS).toBe(500);
    expect(REDIS_COMMAND_TIMEOUT_MS).toBe(500);
  });

  it('gives headers 30 s and the whole request 120 s (room for a 50 MB admin upload)', () => {
    const server = http.createServer();
    applyServerTimeouts(server);
    expect(server.headersTimeout).toBe(30_000);
    expect(server.requestTimeout).toBe(120_000);
  });
});
