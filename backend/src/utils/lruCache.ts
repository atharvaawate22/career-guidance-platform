/**
 * A small in-process LRU with a per-entry TTL and an optional size budget.
 *
 * Sits in front of Redis for hot, read-only responses: a hit costs a Map
 * lookup instead of a Redis round trip plus a copy of a 20-200 KB string.
 * Entries are bounded both by count and by an approximate byte budget (the
 * caller says how big each value is), so a few huge values can't push the
 * process toward the 512 MB limit. Eviction is least-recently-used: a Map
 * keeps insertion order, and every hit re-inserts the key at the end.
 */
export interface LruOptions<V> {
  maxEntries: number;
  ttlMs: number;
  /** Approximate size budget across all entries; 0 = no byte limit. */
  maxBytes?: number;
  /** Size of one value in bytes (e.g. string length). Needed with maxBytes. */
  sizeOf?: (value: V) => number;
  /** Clock, injectable for tests. */
  now?: () => number;
}

interface Entry<V> {
  value: V;
  expiresAt: number;
  size: number;
}

export class LruCache<V> {
  private readonly map = new Map<string, Entry<V>>();
  private bytes = 0;
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly maxBytes: number;
  private readonly sizeOf: (value: V) => number;
  private readonly now: () => number;

  constructor(options: LruOptions<V>) {
    this.maxEntries = options.maxEntries;
    this.ttlMs = options.ttlMs;
    this.maxBytes = options.maxBytes ?? 0;
    this.sizeOf = options.sizeOf ?? (() => 0);
    this.now = options.now ?? Date.now;
  }

  get(key: string): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.remove(key, entry);
      return undefined;
    }
    // Refresh recency: move to the end of the iteration order.
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V): void {
    const size = this.sizeOf(value);
    // A single value bigger than the whole budget would evict everything
    // else and then itself; just don't cache it.
    if (this.maxBytes > 0 && size > this.maxBytes) return;

    const existing = this.map.get(key);
    if (existing) this.remove(key, existing);

    this.map.set(key, { value, expiresAt: this.now() + this.ttlMs, size });
    this.bytes += size;

    while (
      this.map.size > this.maxEntries ||
      (this.maxBytes > 0 && this.bytes > this.maxBytes)
    ) {
      const oldestKey = this.map.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      this.remove(oldestKey, this.map.get(oldestKey)!);
    }
  }

  clear(): void {
    this.map.clear();
    this.bytes = 0;
  }

  get size(): number {
    return this.map.size;
  }

  get totalBytes(): number {
    return this.bytes;
  }

  private remove(key: string, entry: Entry<V>): void {
    this.map.delete(key);
    this.bytes -= entry.size;
  }
}
