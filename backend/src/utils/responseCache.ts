import type { Response } from 'express';
import { TieredCache, CacheSource, SharedStore, Loaded } from './tieredCache';
import { cacheGetBuffer, cacheSetBuffer } from '../config/redis';

/**
 * A fully serialized JSON response, ready to write to the socket.
 *
 * The cached unit is the response body as bytes, not the data behind it. On a
 * hit nothing is parsed or re-serialized: the bytes go out as they are, and
 * the ETag is computed once per entry instead of once per request.
 *
 * Why: a CPU profile of GET /api/v1/cutoffs under load on 0.1 CPU
 * (loadtest/results/profile/) put garbage collection at ~40% of busy time,
 * with JSON.parse of the Redis value, JSON.stringify in res.json, the
 * string-to-Buffer copy in res.send, the Redis reply decode and the ETag
 * hash as the largest per-request costs, all repeated on every cache hit.
 * DB row parsing was ~5%.
 */
export interface CachedJson {
  status: number;
  body: Buffer;
  /** Memoized by sendCachedJson the first time this entry is sent. */
  etag?: string;
}

const redisBufferStore: SharedStore<CachedJson> = {
  get: async (key) => {
    const body = await cacheGetBuffer(key);
    return body ? { status: 200, body } : null;
  },
  set: (key, value, ttlSeconds) => cacheSetBuffer(key, value.body, ttlSeconds),
};

export interface ResponseCacheOptions {
  maxEntries: number;
  /** In-process budget in bytes of body. */
  maxBytes: number;
  ttlMs: number;
  /** Redis TTL in seconds; 0 keeps this cache in-process only. */
  redisTtlSeconds: number;
}

/** Turn a loader's JSON text into a cacheable byte entry. */
export function jsonEntry(
  body: string,
  options: { status?: number; cacheable?: boolean } = {},
): Loaded<CachedJson> {
  const status = options.status ?? 200;
  return {
    value: { status, body: Buffer.from(body, 'utf8') },
    // Only 200s are ever stored, whatever the loader says.
    cacheable: (options.cacheable ?? true) && status === 200,
  };
}

/** TieredCache (LRU -> Redis -> loader, single-flight) over serialized bodies. */
export class ResponseCache {
  private readonly cache: TieredCache<CachedJson>;

  constructor(options: ResponseCacheOptions) {
    this.cache = new TieredCache<CachedJson>({
      maxEntries: options.maxEntries,
      ttlMs: options.ttlMs,
      maxSize: options.maxBytes,
      sizeOf: (entry) => entry.body.length,
      sharedTtlSeconds: options.redisTtlSeconds,
      sharedStore: redisBufferStore,
    });
  }

  async get(
    key: string,
    load: () => Promise<Loaded<CachedJson>>,
  ): Promise<{ entry: CachedJson; source: CacheSource }> {
    const { value, source } = await this.cache.get(key, load);
    return { entry: value, source };
  }

  clearMemory(): void {
    this.cache.clearMemory();
  }
}

/**
 * Write a cached JSON body. Matches what res.json would have sent: the same
 * Content-Type and the same ETag (from the app's own `etag fn`), so
 * conditional requests (If-None-Match -> 304) behave exactly as before.
 * res.send skips its own ETag generation when the header is already set.
 */
export function sendCachedJson(res: Response, entry: CachedJson): void {
  if (entry.etag === undefined) {
    const etagFn = res.req.app.get('etag fn') as
      | ((body: Buffer | string, encoding?: BufferEncoding) => string | undefined)
      | undefined;
    entry.etag = etagFn ? (etagFn(entry.body) ?? '') : '';
  }
  res.status(entry.status);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (entry.etag) res.setHeader('ETag', entry.etag);
  res.send(entry.body);
}
