import { describe, expect, it, vi } from 'vitest';
import { LruCache } from '../src/utils/lruCache';
import { SingleFlight } from '../src/utils/singleFlight';
import { TieredCache, SharedStore, stableStringify } from '../src/utils/tieredCache';

describe('LruCache', () => {
  it('evicts the least recently used entry when over the count limit', () => {
    const lru = new LruCache<number>({ maxEntries: 2, ttlMs: 60_000 });
    lru.set('a', 1);
    lru.set('b', 2);
    expect(lru.get('a')).toBe(1); // a is now most recent
    lru.set('c', 3); // evicts b
    expect(lru.get('b')).toBeUndefined();
    expect(lru.get('a')).toBe(1);
    expect(lru.get('c')).toBe(3);
  });

  it('expires entries after the TTL', () => {
    let now = 1_000;
    const lru = new LruCache<string>({ maxEntries: 10, ttlMs: 100, now: () => now });
    lru.set('k', 'v');
    now += 99;
    expect(lru.get('k')).toBe('v');
    now += 1;
    expect(lru.get('k')).toBeUndefined();
    expect(lru.size).toBe(0);
  });

  it('respects the size budget and skips values larger than the whole budget', () => {
    const lru = new LruCache<string>({
      maxEntries: 100,
      ttlMs: 60_000,
      maxBytes: 10,
      sizeOf: (v) => v.length,
    });
    lru.set('a', 'xxxx');
    lru.set('b', 'yyyy');
    lru.set('c', 'zzzz'); // 12 > 10, evicts a
    expect(lru.get('a')).toBeUndefined();
    expect(lru.totalBytes).toBe(8);
    lru.set('huge', 'x'.repeat(11));
    expect(lru.get('huge')).toBeUndefined();
    expect(lru.totalBytes).toBe(8);
  });

  it('replacing a key does not double count its size', () => {
    const lru = new LruCache<string>({ maxEntries: 10, ttlMs: 60_000, maxBytes: 100, sizeOf: (v) => v.length });
    lru.set('a', 'xxxx');
    lru.set('a', 'yy');
    expect(lru.totalBytes).toBe(2);
    expect(lru.size).toBe(1);
  });
});

describe('SingleFlight', () => {
  it('runs fn once for concurrent callers of the same key', async () => {
    const sf = new SingleFlight<number>();
    let release!: (v: number) => void;
    const fn = vi.fn(() => new Promise<number>((r) => (release = r)));
    const calls = Array.from({ length: 10 }, () => sf.do('k', fn));
    expect(sf.pending).toBe(1);
    release(7);
    await expect(Promise.all(calls)).resolves.toEqual(Array(10).fill(7));
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sf.pending).toBe(0);
  });

  it('does not cache failures: the next call retries', async () => {
    const sf = new SingleFlight<number>();
    await expect(sf.do('k', () => Promise.reject(new Error('db down')))).rejects.toThrow('db down');
    await expect(sf.do('k', () => Promise.resolve(1))).resolves.toBe(1);
  });
});

function memoryStore<T>() {
  const data = new Map<string, T>();
  const store: SharedStore<T> & { data: Map<string, T>; gets: number } = {
    data,
    gets: 0,
    async get(key) {
      store.gets += 1;
      return data.has(key) ? data.get(key)! : null;
    },
    async set(key, value) {
      data.set(key, value);
    },
  };
  return store;
}

describe('TieredCache', () => {
  const make = (store: SharedStore<string>) =>
    new TieredCache<string>({ maxEntries: 10, ttlMs: 60_000, sharedTtlSeconds: 60, sharedStore: store });

  it('a cold key under 20 concurrent requests costs one shared GET and one load', async () => {
    const store = memoryStore<string>();
    const cache = make(store);
    const load = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 5));
      return { value: 'rows', cacheable: true };
    });
    const results = await Promise.all(Array.from({ length: 20 }, () => cache.get('k', load)));
    expect(load).toHaveBeenCalledTimes(1);
    expect(store.gets).toBe(1);
    expect(results.every((r) => r.value === 'rows')).toBe(true);
  });

  it('serves memory, then shared, then origin, cheapest first', async () => {
    const store = memoryStore<string>();
    store.data.set('warm', 'from-redis');
    const cache = make(store);
    const load = vi.fn(async () => ({ value: 'from-db', cacheable: true }));

    expect(await cache.get('warm', load)).toEqual({ value: 'from-redis', source: 'redis' });
    expect(await cache.get('warm', load)).toEqual({ value: 'from-redis', source: 'memory' });
    expect(await cache.get('cold', load)).toEqual({ value: 'from-db', source: 'origin' });
    expect(await cache.get('cold', load)).toEqual({ value: 'from-db', source: 'memory' });
    expect(store.data.get('cold')).toBe('from-db');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not store non-cacheable results in either tier', async () => {
    const store = memoryStore<string>();
    const cache = make(store);
    const load = vi.fn(async () => ({ value: 'not-found', cacheable: false }));
    await cache.get('k', load);
    await cache.get('k', load);
    expect(load).toHaveBeenCalledTimes(2);
    expect(store.data.has('k')).toBe(false);
  });
});

describe('stableStringify', () => {
  it('ignores key order', () => {
    expect(stableStringify({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(
      stableStringify({ a: [2, { c: 4, d: 3 }], b: 1 }),
    );
  });
});
