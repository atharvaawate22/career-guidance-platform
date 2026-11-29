import { TieredCache } from '../../utils/tieredCache';

export interface CollegeMetaOption {
  code: string | null;
  name: string;
}

/** One academic year's loaded CAP rounds, e.g. { year: 2026, rounds: [1] } —
 *  lets the frontend build the year/round selectors from what actually exists
 *  in `cutoffs` instead of hardcoding which rounds are live. */
export interface AvailableYearRounds {
  year: number;
  rounds: number[];
}

export interface CutoffMetaPayload {
  colleges: CollegeMetaOption[];
  branches: string[];
  cities: string[];
  availableRounds: AvailableYearRounds[];
}

interface CutoffMetaCacheKeyInput {
  year?: number;
  collegeCode?: string;
  collegeName?: string;
  branches?: string[];
  cities?: string[];
}

const META_CACHE_TTL_MS = 15 * 60 * 1000;
const META_REDIS_TTL_SECONDS = 60 * 60; // 1h — short so data changes (e.g. city re-maps) self-heal without a redeploy
const META_CACHE_MAX_ENTRIES = 200;

// In-process LRU (15 min) in front of Redis (1 h), with single-flight over the
// Redis lookup and the DB load. Replaces a hand-rolled TTL map whose eviction
// was by insertion order, and whose in-flight coalescing covered only the DB
// load, so a burst on a cold key still sent one Redis GET per request.
const metaCache = new TieredCache<CutoffMetaPayload>({
  maxEntries: META_CACHE_MAX_ENTRIES,
  ttlMs: META_CACHE_TTL_MS,
  sharedTtlSeconds: META_REDIS_TTL_SECONDS,
});

const normalizeList = (values?: string[]) =>
  [...new Set((values ?? []).map((value) => value.trim().toLowerCase()))]
    .filter(Boolean)
    .sort();

export const buildCutoffMetaCacheKey = ({
  year,
  collegeCode,
  collegeName,
  branches,
  cities,
}: CutoffMetaCacheKeyInput): string =>
  JSON.stringify({
    year: year ?? null,
    collegeCode: collegeCode?.trim() || null,
    collegeName: collegeName?.trim().toLowerCase() || null,
    branches: normalizeList(branches),
    cities: normalizeList(cities),
  });

export const getOrLoadCutoffMeta = async (
  keyInput: CutoffMetaCacheKeyInput,
  loader: () => Promise<CutoffMetaPayload>,
): Promise<CutoffMetaPayload> => {
  const cacheKey = buildCutoffMetaCacheKey(keyInput);
  // Version suffix lets us bust cached metadata on deploy: bumping it makes
  // lookups miss the stale Redis entries so fresh values reload from the DB.
  // v5 — swept the full branch_group list for duplicates/formatting bugs (& vs and,
  // stray "(AI)and" spacing glitch, ALL CAPS one-offs, missing bracket spaces).
  // v6 — added availableRounds; a v5-cached payload has no such field.
  // v7 — 13 colleges' city/city_normalized corrected (garbage college-name-as-city,
  // an orphaned town, a NULL row); force-busts any v6 payload cached before the fix.
  // v8 - 2026 CAP Rounds III+IV loaded (2026 is now a complete four-round year)
  // and two new colleges added; force-busts any v7 payload that predates them.
  const redisKey = `cutoffs:meta:v8:${cacheKey}`;
  const { value } = await metaCache.get(redisKey, async () => ({
    value: await loader(),
    cacheable: true,
  }));
  return value;
};

export const invalidateCutoffMetaCache = () => {
  metaCache.clearMemory();
};
