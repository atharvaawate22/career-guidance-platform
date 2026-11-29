import { CutoffFilters } from './cutoffs.types';
import { CutoffsRepository } from './cutoffs.repository';
import { ACTIVE_CUTOFF_YEAR } from '../../config/constants';
import { CacheSource, stableStringify } from '../../utils/tieredCache';
import { CachedJson, ResponseCache, jsonEntry } from '../../utils/responseCache';

// getCollegeCutoffs (below) intentionally stays pinned to ACTIVE_CUTOFF_YEAR —
// the per-college SSR/SEO pages show only the final, primary dataset.

const cutoffsRepository = new CutoffsRepository();
const CUTOFFS_CACHE_TTL_SECONDS = 6 * 60 * 60;

/**
 * In-process tier in front of Redis. Cutoff data changes only when a new
 * round is loaded (followed by a Redis flush, see scripts/lib/
 * bustCutoffsCache.js, and usually a redeploy, which also empties this), so
 * the short TTL just bounds staleness across instances.
 */
const MEMORY_TTL_MS = 5 * 60 * 1000;

/**
 * Both caches hold the complete serialized response body (see
 * utils/responseCache.ts), so a hit is sent without any JSON work. The Redis
 * keys carry a v2 segment because the stored value changed shape: v1 held the
 * {rows, total} data, v2 holds the response bytes. Old v1 keys are simply
 * never read again and expire on their 6 h TTL.
 */
export class CutoffsService {
  private readonly listCache = new ResponseCache({
    maxEntries: 500,
    maxBytes: 48 * 1024 * 1024,
    ttlMs: MEMORY_TTL_MS,
    redisTtlSeconds: CUTOFFS_CACHE_TTL_SECONDS,
  });

  private readonly collegeCache = new ResponseCache({
    maxEntries: 400, // ~390 colleges
    maxBytes: 48 * 1024 * 1024,
    ttlMs: MEMORY_TTL_MS,
    redisTtlSeconds: CUTOFFS_CACHE_TTL_SECONDS,
  });

  /** Drop the in-process tier (tests, or after a data reload). */
  clearMemoryCache(): void {
    this.listCache.clearMemory();
    this.collegeCache.clearMemory();
  }

  /** The full `{ success, data, total }` response for the explorer list. */
  async getCutoffsResponse(
    filters: CutoffFilters,
  ): Promise<{ entry: CachedJson; source: CacheSource }> {
    // filters.year is already resolved by the controller (defaults to
    // ACTIVE_CUTOFF_YEAR, overridable) — it must flow through as-is here so
    // the cache key and the query actually vary by year.
    const cacheKey = `cutoffs:v2:${stableStringify(filters)}`;
    return this.listCache.get(cacheKey, async () => {
      const { rows, total } = await cutoffsRepository.getCutoffs(filters);
      return jsonEntry(JSON.stringify({ success: true, data: rows, total }));
    });
  }

  /**
   * The full response for one college page: `{ success, data }` with status
   * 200, or the 404 body for an unknown code (never cached, so junk codes
   * keep no keys in Redis).
   */
  async getCollegeCutoffsResponse(
    collegeCode: string,
  ): Promise<{ entry: CachedJson; source: CacheSource }> {
    const cacheKey = `cutoffs:college:v2:${ACTIVE_CUTOFF_YEAR}:${collegeCode}`;
    return this.collegeCache.get(cacheKey, async () => {
      const { college, rows } = await cutoffsRepository.getCollegeCutoffs(
        collegeCode,
        ACTIVE_CUTOFF_YEAR,
      );
      if (!college) {
        return jsonEntry(
          JSON.stringify({
            success: false,
            error: { code: 'COLLEGE_NOT_FOUND', message: 'College not found.' },
          }),
          { status: 404, cacheable: false },
        );
      }
      return jsonEntry(
        JSON.stringify({
          success: true,
          data: { college, cutoffs: rows, year: ACTIVE_CUTOFF_YEAR },
        }),
      );
    });
  }
}
