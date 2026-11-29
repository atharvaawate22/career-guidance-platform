import { CutoffRow, CutoffFilters, CollegeInfo } from './cutoffs.types';
import { CutoffsRepository } from './cutoffs.repository';
import { ACTIVE_CUTOFF_YEAR } from '../../config/constants';
import { TieredCache, CacheSource, stableStringify } from '../../utils/tieredCache';

// getCollegeCutoffs (below) intentionally stays pinned to ACTIVE_CUTOFF_YEAR —
// the per-college SSR/SEO pages show only the final, primary dataset.

const cutoffsRepository = new CutoffsRepository();
const CUTOFFS_CACHE_TTL_SECONDS = 6 * 60 * 60;

/**
 * In-process tier in front of Redis. Cutoff data changes only when a new
 * round is loaded (followed by a Redis flush and a redeploy, which also
 * empties this), so the short TTL just bounds staleness across instances.
 * Sizes are bounded in rows, the unit that drives memory here.
 */
const MEMORY_TTL_MS = 5 * 60 * 1000;

type CutoffList = { rows: CutoffRow[]; total: number };
type CollegeCutoffs = { college: CollegeInfo | null; rows: CutoffRow[] };

export class CutoffsService {
  private readonly listCache = new TieredCache<CutoffList>({
    maxEntries: 500,
    ttlMs: MEMORY_TTL_MS,
    maxSize: 60_000, // rows
    sizeOf: (v) => v.rows.length,
    sharedTtlSeconds: CUTOFFS_CACHE_TTL_SECONDS,
  });

  private readonly collegeCache = new TieredCache<CollegeCutoffs>({
    maxEntries: 400, // ~390 colleges
    ttlMs: MEMORY_TTL_MS,
    maxSize: 120_000, // rows
    sizeOf: (v) => v.rows.length,
    sharedTtlSeconds: CUTOFFS_CACHE_TTL_SECONDS,
  });

  /** Drop the in-process tier (tests, or after a data reload). */
  clearMemoryCache(): void {
    this.listCache.clearMemory();
    this.collegeCache.clearMemory();
  }

  async getCutoffs(
    filters: CutoffFilters,
  ): Promise<{ rows: CutoffRow[]; total: number; cached: boolean; source: CacheSource }> {
    // filters.year is already resolved by the controller (defaults to
    // ACTIVE_CUTOFF_YEAR, overridable) — it must flow through as-is here so
    // the cache key and the query actually vary by year.
    const cacheKey = `cutoffs:${stableStringify(filters)}`;
    const { value, source } = await this.listCache.get(cacheKey, async () => ({
      value: await cutoffsRepository.getCutoffs(filters),
      cacheable: true,
    }));
    return { ...value, cached: source !== 'origin', source };
  }

  async getCollegeCutoffs(collegeCode: string): Promise<{
    college: CollegeInfo | null;
    rows: CutoffRow[];
    cached: boolean;
    source: CacheSource;
  }> {
    const cacheKey = `cutoffs:college:v1:${ACTIVE_CUTOFF_YEAR}:${collegeCode}`;
    const { value, source } = await this.collegeCache.get(cacheKey, async () => {
      const result = await cutoffsRepository.getCollegeCutoffs(
        collegeCode,
        ACTIVE_CUTOFF_YEAR,
      );
      // Don't cache misses for unknown codes — keeps junk keys out of Redis.
      return { value: result, cacheable: result.college !== null };
    });
    return { ...value, cached: source !== 'origin', source };
  }
}
