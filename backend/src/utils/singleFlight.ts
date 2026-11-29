/**
 * Coalesces concurrent calls for the same key into one in-flight promise.
 *
 * When a popular cache entry is missing (cold start, TTL expiry, a deploy),
 * N simultaneous identical requests would otherwise each run the same DB
 * query and hold N pool connections. With single-flight the first caller runs
 * `fn` and the rest await its promise, so a cold key costs one query.
 *
 * Only concurrent callers share a result; the key is forgotten as soon as the
 * promise settles, so a failure is not cached and the next call retries.
 * Per process (each instance coalesces its own callers).
 */
export class SingleFlight<T> {
  private readonly inflight = new Map<string, Promise<T>>();

  do(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key);
    if (existing) return existing;

    const promise = (async () => {
      try {
        return await fn();
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, promise);
    return promise;
  }

  /** Number of keys currently in flight (for tests and diagnostics). */
  get pending(): number {
    return this.inflight.size;
  }
}
