import { LruCache } from './lruCache';
import { SingleFlight } from './singleFlight';
import { cacheGet, cacheSet } from '../config/redis';

/** Where a cached value came from, for the X-Cache headers and metrics. */
export type CacheSource = 'memory' | 'redis' | 'origin';

/** The shared (cross-instance) tier. Defaults to Redis with JSON encoding. */
export interface SharedStore<T> {
  get(key: string): Promise<T | null>;
  set(key: string, value: T, ttlSeconds: number): Promise<void>;
}

export const redisJsonStore = <T>(): SharedStore<T> => ({
  get: (key) => cacheGet<T>(key),
  set: (key, value, ttlSeconds) => cacheSet(key, value, ttlSeconds),
});

export interface TieredCacheOptions<T> {
  /** In-process LRU bounds. */
  maxEntries: number;
  ttlMs: number;
  /** Budget for the summed `sizeOf` of all entries; 0 = count limit only. */
  maxSize?: number;
  sizeOf?: (value: T) => number;
  /** Shared-tier TTL in seconds; 0 keeps the cache in-process only. */
  sharedTtlSeconds: number;
  sharedStore?: SharedStore<T>;
}

export interface Loaded<T> {
  value: T;
  /** False for results that must not be stored (e.g. "not found"). */
  cacheable: boolean;
}

/**
 * Read-through cache with three steps, cheapest first:
 *   1. in-process LRU (short TTL, bounded): no I/O at all;
 *   2. shared store (Redis, long TTL): one round trip, shared by instances;
 *   3. the loader (the DB query).
 * Steps 2 and 3 run under single-flight, so N concurrent requests for the
 * same missing key cost one Redis GET and at most one DB query, not N.
 */
export class TieredCache<T> {
  private readonly lru: LruCache<T>;
  private readonly flights = new SingleFlight<{ value: T; source: CacheSource }>();
  private readonly shared: SharedStore<T>;

  constructor(private readonly options: TieredCacheOptions<T>) {
    this.lru = new LruCache<T>({
      maxEntries: options.maxEntries,
      ttlMs: options.ttlMs,
      maxBytes: options.maxSize ?? 0,
      sizeOf: options.sizeOf,
    });
    this.shared = options.sharedStore ?? redisJsonStore<T>();
  }

  async get(
    key: string,
    load: () => Promise<Loaded<T>>,
  ): Promise<{ value: T; source: CacheSource }> {
    const hit = this.lru.get(key);
    if (hit !== undefined) return { value: hit, source: 'memory' };

    return this.flights.do(key, async () => {
      if (this.options.sharedTtlSeconds > 0) {
        const fromShared = await this.shared.get(key);
        if (fromShared !== null && fromShared !== undefined) {
          this.lru.set(key, fromShared);
          return { value: fromShared, source: 'redis' as const };
        }
      }

      const { value, cacheable } = await load();
      if (cacheable) {
        this.lru.set(key, value);
        if (this.options.sharedTtlSeconds > 0) {
          // Fire and forget: the response doesn't wait on the cache write,
          // and the store swallows its own errors.
          void this.shared.set(key, value, this.options.sharedTtlSeconds);
        }
      }
      return { value, source: 'origin' as const };
    });
  }

  /** Drop the in-process tier only; shared entries expire on their own TTL. */
  clearMemory(): void {
    this.lru.clear();
  }
}

/**
 * JSON.stringify with object keys sorted, so two filter objects that differ
 * only in key order map to the same cache key.
 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
