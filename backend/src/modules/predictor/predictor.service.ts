import { PredictorRepository } from './predictor.repository';
import {
  PredictorRequest,
  PredictorResponse,
  CollegeOption,
} from './predictor.types';
import {
  ACTIVE_CUTOFF_YEAR,
  ACTIVE_CAP_ROUND,
  PER_TIER_LIMIT,
} from '../../config/constants';
import { cacheGetString, cacheSetString } from '../../config/redis';
import { HttpError } from '../../utils/httpError';
import { TieredCache, stableStringify } from '../../utils/tieredCache';

const predictorRepository = new PredictorRepository();
const PREDICTOR_CACHE_TTL_SECONDS = 6 * 60 * 60;

type Tiers = Pick<PredictorResponse, 'safe' | 'target' | 'dream'>;
type PredictorMeta = PredictorResponse['meta'];

/**
 * Second-level cache, keyed by the EFFECTIVE RANK plus the filters that
 * actually reach the eligibility query, instead of by the raw request.
 *
 * This is lossless: the tiers are a pure function of (rank, filters), so two
 * requests that land on the same rank get byte-identical results, and the
 * per-request parts of the response (inputMode, inputPercentile, the window)
 * are rebuilt for each caller. Percentile is NOT rounded: on the 2026 R1 data
 * a 0.01 step moves the estimated rank by under 5% of the tier window near
 * the top, but by 75-95% of it in sparse bands (around 95, 70 and 60), which
 * would visibly reshuffle Safe/Target/Dream for those students.
 *
 * What it buys: a rank-mode request and any percentile that maps to the same
 * rank share one entry; request fields the query ignores (homeUniversity,
 * branch, stage, level, year) no longer split the key; and concurrent
 * identical misses are coalesced (single-flight) into one DB query.
 *
 * The entry is the tiers' JSON text, not objects. A miss serializes the tiers
 * once, and that one string is both stored and spliced into the response; a
 * hit serializes nothing but the small meta object. This replaced a
 * whole-response cache keyed by the raw request: under load (7-decimal
 * percentiles, so nearly every request misses) its extra JSON.stringify per
 * miss cost a third of predict's throughput on 0.1 CPU
 * (loadtest/results/after-fixes.md).
 */
function tiersCacheKey(filters: Record<string, unknown>): string {
  // Under the "cutoffs:" prefix on purpose: scripts/lib/bustCutoffsCache.js
  // deletes "cutoffs:*" after a data load, so these entries are busted too.
  return `cutoffs:predictor-tiers:v1:${stableStringify(filters)}`;
}

/**
 * Rank-only windowing (Formula A): h = 50 * sqrt(rank)
 * Full relevant window: [rank - h, rank + h]
 *
 * Zone split over full window (2h total):
 * - Dream: 25%  => [rank - h, rank - 0.5h]
 * - Target: 40% => (rank - 0.5h, rank + 0.3h]
 * - Safe: 35%   => (rank + 0.3h, rank + h]
 */
function getDynamicThresholds(rank: number): {
  targetAbove: number;
  targetBelow: number;
  floorGap: number;
  ceilGap: number;
} {
  const h = Math.round(50 * Math.sqrt(rank));
  const targetAbove = Math.round(0.5 * h);
  const targetBelow = Math.round(0.3 * h);
  // floorGap and ceilGap are currently equal (both = h), so the relevance
  // window is symmetric around the student's rank. If the thresholds are
  // ever made asymmetric, update min/max_cutoff_rank below accordingly.
  const floorGap = h;
  const ceilGap = h;
  return { targetAbove, targetBelow, floorGap, ceilGap };
}

export class PredictorService {
  private readonly tiersCache = new TieredCache<string>({
    maxEntries: 500,
    ttlMs: 5 * 60 * 1000,
    maxSize: 32 * 1024 * 1024, // characters of JSON
    sizeOf: (json) => json.length,
    sharedTtlSeconds: PREDICTOR_CACHE_TTL_SECONDS,
    sharedStore: { get: cacheGetString, set: cacheSetString },
  });

  /** Drop the in-process tier (tests, or after a data reload). */
  clearMemoryCache(): void {
    this.tiersCache.clearMemory();
  }

  /** The prediction as an object (parses the JSON below; tests and callers that need objects). */
  async predictColleges(request: PredictorRequest): Promise<PredictorResponse> {
    return JSON.parse(await this.predictCollegesJson(request)) as PredictorResponse;
  }

  /**
   * The prediction as JSON text, byte-identical to JSON.stringify of the
   * PredictorResponse object (keys safe, target, dream, meta, in that order).
   * The controller sends this as-is.
   */
  async predictCollegesJson(request: PredictorRequest): Promise<string> {
    // Validate at least one score input
    if (
      (request.rank === undefined || request.rank === null) &&
      (request.percentile === undefined || request.percentile === null)
    ) {
      throw new HttpError(400, 'Either rank or percentile is required', {
        code: 'VALIDATION_ERROR',
      });
    }

    if (
      request.rank !== undefined &&
      (request.rank < 1 || isNaN(request.rank))
    ) {
      throw new HttpError(400, 'Rank must be a positive number', {
        code: 'VALIDATION_ERROR',
      });
    }

    if (
      request.percentile !== undefined &&
      (request.percentile < 0 ||
        request.percentile > 100 ||
        isNaN(request.percentile))
    ) {
      throw new HttpError(400, 'Percentile must be between 0 and 100', {
        code: 'VALIDATION_ERROR',
      });
    }

    const inputMode: 'rank' | 'percentile' =
      request.rank !== undefined && request.rank !== null
        ? 'rank'
        : 'percentile';

    let effectiveRank: number;
    if (inputMode === 'rank') {
      effectiveRank = Number(request.rank);
    } else {
      const estimatedRank =
        await predictorRepository.estimateRankFromPercentile(
          ACTIVE_CUTOFF_YEAR,
          Number(request.percentile),
        );
      if (!estimatedRank) {
        throw new HttpError(
          422,
          'Unable to estimate rank from percentile for the selected year',
          {
            code: 'RANK_ESTIMATION_FAILED',
            publicMessage:
              'We could not estimate a rank for that percentile and year. Please enter your CET rank instead.',
          },
        );
      }
      effectiveRank = estimatedRank;
    }

    const { targetAbove, targetBelow, floorGap, ceilGap } =
      getDynamicThresholds(effectiveRank);

    // Everything the eligibility query depends on. The tier boundaries and
    // window are derived from effectiveRank, so the rank stands in for them.
    const queryInputs = {
      year: ACTIVE_CUTOFF_YEAR,
      cap_round: ACTIVE_CAP_ROUND,
      category: request.category,
      gender: request.gender,
      minority_types: request.minority_types,
      minority_groups: request.minority_groups,
      preferred_branches: request.preferred_branches,
      cities: request.cities,
      include_tfws: request.include_tfws,
    };

    const { value: tiersJson } = await this.tiersCache.get(
      tiersCacheKey({ ...queryInputs, include_tfws: !!request.include_tfws, rank: effectiveRank }),
      async () => ({
        value: JSON.stringify(
          await this.loadTiers(queryInputs, effectiveRank, {
            targetAbove,
            targetBelow,
            floorGap,
            ceilGap,
          }),
        ),
        cacheable: true,
      }),
    );

    const meta: PredictorMeta = {
      inputMode,
      effectiveRank,
      inputPercentile:
        inputMode === 'percentile' ? Number(request.percentile) : undefined,
      windowFloor: Math.max(1, effectiveRank - ceilGap),
      windowCeil: effectiveRank + floorGap,
      perTierLimit: PER_TIER_LIMIT,
    };
    // tiersJson is `{"safe":[...],"target":[...],"dream":[...]}`; append meta
    // as the last key, exactly where JSON.stringify({...tiers, meta}) puts it.
    return `${tiersJson.slice(0, -1)},"meta":${JSON.stringify(meta)}}`;
  }

  private async loadTiers(
    queryInputs: Omit<
      Parameters<PredictorRepository['getEligibleColleges']>[0],
      'min_cutoff_rank' | 'max_cutoff_rank' | 'effective_rank' | 'target_above' | 'target_below'
    >,
    effectiveRank: number,
    { targetAbove, targetBelow, floorGap, ceilGap }: ReturnType<typeof getDynamicThresholds>,
  ): Promise<Tiers> {
    // Apply relevance window in SQL to avoid scanning and transferring rows
    // that will be discarded during post-processing.
    const colleges = await predictorRepository.getEligibleColleges({
      ...queryInputs,
      min_cutoff_rank: Math.max(1, effectiveRank - ceilGap),
      max_cutoff_rank: effectiveRank + floorGap,
      // Tier boundaries. Classification itself happens in SQL so the row cap
      // can be applied per tier — see PER_TIER_LIMIT in the repository.
      effective_rank: effectiveRank,
      target_above: targetAbove,
      target_below: targetBelow,
    });

    // Grouping only — the tier is already assigned. The relevance-window filter
    // that used to run here was strictly weaker than what SQL now enforces:
    // NULL cutoff_rank can't satisfy `closing_rank >= $min` (and is excluded
    // again in the `tiered` CTE), closing_rank is an INTEGER column so it never
    // arrives as NaN, and the [r - ceilGap, r + floorGap] bounds are applied in
    // the WHERE clause with the lower bound additionally clamped to >= 1.
    const safe: CollegeOption[] = [];
    const target: CollegeOption[] = [];
    const dream: CollegeOption[] = [];

    for (const college of colleges) {
      if (college.tier === 'safe') safe.push(college);
      else if (college.tier === 'target') target.push(college);
      else dream.push(college);
    }

    // Sort: lower cutoff rank = better/harder college; most attainable dream first
    safe.sort((a, b) => Number(a.cutoff_rank) - Number(b.cutoff_rank));
    target.sort((a, b) => Number(a.cutoff_rank) - Number(b.cutoff_rank));
    dream.sort((a, b) => Number(b.cutoff_rank) - Number(a.cutoff_rank));

    return { safe, target, dream };
  }
}
