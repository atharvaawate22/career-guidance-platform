import { PredictorRepository } from './predictor.repository';
import {
  PredictorRequest,
  PredictorResponse,
  CollegeOption,
} from './predictor.types';
import {
  ACTIVE_CUTOFF_YEAR,
  ACTIVE_CAP_ROUND,
  PERCENTILE_RANK_GROWTH,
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
 * a 0.01 step can move the estimated rank a lot in sparse bands (around 95, 70
 * and 60), which would visibly reshuffle Safe/Target/Dream for those students.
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
  return `cutoffs:predictor-tiers:v2:${stableStringify(filters)}`;
}

/**
 * Tier rule: how far did last year's cutoff get, compared with this student?
 *
 *   Safe   : in Round I it closed 35% past their rank    r1 >= rank * 1.35
 *   Target : by Round III it reached about their rank    r3 >= rank * 0.95
 *   Dream  : by the last round it got at least 40% there r4 >= rank * 0.40
 *
 * The margins come from a walk-forward backtest on the 2019-2026 cutoffs
 * (docs/predictor-backtest). Re-tune them there after loading a new year.
 */
export const TIER_MARGINS = { safe: 1.35, target: 0.95, dream: 0.4 } as const;

function getTierThresholds(rank: number) {
  // Closing ranks are integers, so ">= x" equals ">= ceil(x)". Rounding first
  // removes float noise such as 20000 * 1.35 = 27000.000000000004.
  const from = (margin: number) => Math.ceil(Number((rank * margin).toFixed(4)));
  return {
    safeFrom: from(TIER_MARGINS.safe),
    targetFrom: from(TIER_MARGINS.target),
    dreamFrom: from(TIER_MARGINS.dream),
  };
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
      // The estimate is a rank on last year's merit list; this year's is longer.
      effectiveRank = Math.max(1, Math.round(estimatedRank * PERCENTILE_RANK_GROWTH));
    }

    const thresholds = getTierThresholds(effectiveRank);

    // Everything the eligibility query depends on. The tier thresholds are
    // derived from effectiveRank, so the rank stands in for them.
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
          await this.loadTiers(queryInputs, effectiveRank, thresholds),
        ),
        cacheable: true,
      }),
    );

    const meta: PredictorMeta = {
      inputMode,
      effectiveRank,
      inputPercentile:
        inputMode === 'percentile' ? Number(request.percentile) : undefined,
      rankGrowth: inputMode === 'percentile' ? PERCENTILE_RANK_GROWTH : undefined,
      ...thresholds,
    };
    // tiersJson is `{"safe":[...],"target":[...],"dream":[...]}`; append meta
    // as the last key, exactly where JSON.stringify({...tiers, meta}) puts it.
    return `${tiersJson.slice(0, -1)},"meta":${JSON.stringify(meta)}}`;
  }

  private async loadTiers(
    queryInputs: Omit<
      Parameters<PredictorRepository['getEligibleColleges']>[0],
      'effective_rank' | 'safe_from' | 'target_from' | 'dream_from'
    >,
    effectiveRank: number,
    { safeFrom, targetFrom, dreamFrom }: ReturnType<typeof getTierThresholds>,
  ): Promise<Tiers> {
    // Classification happens in SQL so the row cap can apply per tier.
    const colleges = await predictorRepository.getEligibleColleges({
      ...queryInputs,
      effective_rank: effectiveRank,
      safe_from: safeFrom,
      target_from: targetFrom,
      dream_from: dreamFrom,
    });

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
