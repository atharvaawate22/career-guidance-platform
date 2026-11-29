import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withTimeout, OUTBOUND_TIMEOUTS_MS } from '../src/utils/timeout';
import { applyServerTimeouts, SERVER_REQUEST_TIMEOUT_MS } from '../src/server';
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

  it('keeps every outbound limit well under the 30 s server request timeout', () => {
    for (const ms of Object.values(OUTBOUND_TIMEOUTS_MS)) {
      expect(ms).toBeGreaterThan(0);
      expect(ms).toBeLessThan(SERVER_REQUEST_TIMEOUT_MS);
    }
  });
});

describe('Redis and HTTP server timeouts', () => {
  it('bounds Redis connect and command time to about 500 ms by default', () => {
    expect(REDIS_CONNECT_TIMEOUT_MS).toBe(500);
    expect(REDIS_COMMAND_TIMEOUT_MS).toBe(500);
  });

  it('sets requestTimeout to 30 s and keeps headersTimeout within it', () => {
    const server = http.createServer();
    applyServerTimeouts(server);
    expect(server.requestTimeout).toBe(30_000);
    expect(server.headersTimeout).toBeLessThanOrEqual(30_000);
  });
});
