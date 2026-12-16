import { query } from '../../config/database';
import { CollegeOption, PredictorFilters } from './predictor.types';
import {
  ACTIVE_CAP_ROUND,
  PER_TIER_LIMIT,
  SAFE_TIER_LIMIT,
} from '../../config/constants';
import {
  buildCategoryCondition,
  buildGenderCondition,
  buildCollegeMinorityCondition,
} from '../../utils/cutoffFilters';

export class PredictorRepository {
  /**
   * Estimate a CET rank from a percentile by linearly interpolating between the
   * two bracketing known percentile→rank points in the active round's Stage I
   * cutoffs.
   *
   * Previously this snapped to whichever single bracketing point was nearest,
   * which quantises the estimate onto the discrete cutoff grid — across a
   * sparse stretch, two students a few hundredths of a percentile apart got the
   * same rank back, and a percentile falling mid-gap was off by however wide
   * the gap happened to be. Interpolating uses both points it already fetched.
   *
   * Both CTEs are single-row index scans on idx_cutoffs_percentile_lookup
   * (migration 025), which exists specifically for this query — see that file
   * for the before/after measurements.
   *
   * All India quota rows are excluded: their percentile is a JEE Main
   * percentile and their rank an All India rank, a different exam on a
   * different scale. Mixed in, they made the 95th percentile read as rank
   * ~5,400 instead of ~21,200 on the 2026 data.
   *
   * Returns null ONLY when the table holds no usable point at all for
   * (year, ACTIVE_CAP_ROUND, stage 'I'). PredictorService maps that to a 422
   * RANK_ESTIMATION_FAILED. Every other case — percentile above the maximum
   * known, below the minimum, or landing exactly on a known point — clamps to a
   * real rank, which is the pre-existing behaviour and is preserved exactly.
   */
  async estimateRankFromPercentile(
    year: number,
    percentile: number,
  ): Promise<number | null> {
    const sql = `
      WITH below AS (
        SELECT closing_percentile AS pct, closing_rank AS rnk
        FROM cutoffs
        WHERE academic_year = $1
          AND cap_round = $2
          AND stage = 'I'
          AND allotment_pool IS DISTINCT FROM 'AI'
          AND closing_rank IS NOT NULL
          AND closing_percentile IS NOT NULL
          AND closing_percentile <= $3::numeric
        -- Backward index scan. The secondary DESC takes the WORST rank among
        -- rows sharing the bracketing percentile, which keeps below.rnk >=
        -- above.rnk (rank falls as percentile rises) and so keeps the
        -- interpolation monotonic even where percentiles tie.
        ORDER BY closing_percentile DESC, closing_rank DESC
        LIMIT 1
      ),
      above AS (
        SELECT closing_percentile AS pct, closing_rank AS rnk
        FROM cutoffs
        WHERE academic_year = $1
          AND cap_round = $2
          AND stage = 'I'
          AND allotment_pool IS DISTINCT FROM 'AI'
          AND closing_rank IS NOT NULL
          AND closing_percentile IS NOT NULL
          AND closing_percentile >= $3::numeric
        -- Forward scan, mirror-image tie-break (BEST rank).
        ORDER BY closing_percentile ASC, closing_rank ASC
        LIMIT 1
      )
      SELECT
        CASE
          -- No usable data at all for this (year, round, stage) -> caller 422s.
          WHEN b.pct IS NULL AND a.pct IS NULL THEN NULL
          -- Below the minimum known percentile: clamp to the worst known rank
          -- rather than extrapolating past the data.
          WHEN b.pct IS NULL THEN a.rnk
          -- Above the maximum known percentile (e.g. 100): clamp to the best
          -- known rank.
          WHEN a.pct IS NULL THEN b.rnk
          -- Exact hit: both brackets collapse onto one percentile, so the
          -- interpolation denominator would be zero. LEAST reproduces the old
          -- "ORDER BY ABS(...), cutoff_rank ASC" tie-break exactly.
          WHEN a.pct = b.pct THEN LEAST(a.rnk, b.rnk)
          ELSE GREATEST(
            1,
            ROUND(b.rnk + (a.rnk - b.rnk) * (($3::numeric - b.pct) / (a.pct - b.pct)))
          )::int
        END AS cutoff_rank
      -- LEFT JOIN onto a one-row anchor so the statement always returns exactly
      -- one row, with NULL meaning "bracket not found" rather than no row at all.
      FROM (VALUES (1)) AS anchor(one)
      LEFT JOIN below b ON TRUE
      LEFT JOIN above a ON TRUE
    `;

    const result = await query(sql, [year, ACTIVE_CAP_ROUND, percentile], {
      name: 'predictor.estimate_rank_from_percentile',
    });
    const estimated = result.rows[0]?.cutoff_rank;
    // Explicit null check rather than `if (!estimated)`: rank 0 is not a valid
    // CET rank, but reaching the 422 by way of 0 being falsy would be accidental.
    if (estimated === undefined || estimated === null) return null;
    return Number(estimated);
  }

  /**
   * Classify every seat the student is eligible for, from last year's cutoffs.
   * The rule and its margins live in PredictorService (TIER_MARGINS); this
   * method receives them as plain rank thresholds.
   *
   * One option = college + branch + category. Each of its three numbers is the
   * loosest (highest) closing rank across seat pools and stages:
   *   r1 = the base round (Round I), r3 = any round up to III, r4 = any round.
   */
  async getEligibleColleges(
    filters: PredictorFilters,
  ): Promise<CollegeOption[]> {
    // Conditions on `cutoffs` run inside the aggregate; conditions on the
    // course/college dimensions run after it, so the aggregate stays an
    // index-only scan of idx_cutoffs_explorer.
    const seatConditions: string[] = [];
    const courseConditions: string[] = [];
    const values: unknown[] = [];
    let p = 1;

    const pYear = p++;
    seatConditions.push(`co.academic_year = $${pYear}`);
    values.push(filters.year);

    const pBaseRound = p++;
    seatConditions.push(`co.cap_round >= $${pBaseRound}`);
    values.push(filters.cap_round);

    const cat = buildCategoryCondition(
      filters.category,
      !!filters.include_tfws,
      p,
      'co',
    );
    if (cat.condition) {
      seatConditions.push(cat.condition);
      values.push(...cat.values);
      p = cat.nextIndex;
    }

    const gen = buildGenderCondition(filters.gender, p, 'co');
    if (gen.condition) {
      seatConditions.push(gen.condition);
      values.push(...gen.values);
      p = gen.nextIndex;
    }

    const min = buildCollegeMinorityCondition(
      filters.minority_types,
      filters.minority_groups,
      p,
      'col',
    );
    if (min.condition) {
      courseConditions.push(min.condition);
      values.push(...min.values);
      p = min.nextIndex;
    }

    if (filters.preferred_branches && filters.preferred_branches.length > 0) {
      courseConditions.push(`c.branch_group = ANY($${p++}::text[])`);
      values.push(filters.preferred_branches);
    }

    if (filters.cities && filters.cities.length > 0) {
      courseConditions.push(`col.city_normalized = ANY($${p++}::text[])`);
      values.push(filters.cities.map((cty) => cty.trim().toLowerCase()));
    }

    const courseWhere =
      courseConditions.length > 0
        ? `WHERE ${courseConditions.join(' AND ')}`
        : '';

    // Allocated last, after the builders above have consumed a variable number
    // of placeholders. pg binds `values` positionally, so the push order must
    // match the allocation order.
    const pRank = p++;
    const pSafe = p++;
    const pTarget = p++;
    const pDream = p++;
    values.push(
      filters.effective_rank,
      filters.safe_from,
      filters.target_from,
      filters.dream_from,
    );

    const sql = `
      WITH seats AS (
        -- One row per course + category. The representative base-round row
        -- (id, gender, percentile) is the one with the loosest closing rank.
        SELECT
          co.course_id,
          COALESCE(co.category, co.subquota) AS category,
          (array_agg(co.id ORDER BY co.closing_rank DESC, co.closing_percentile ASC)
            FILTER (WHERE co.cap_round = $${pBaseRound}))[1] AS id,
          (array_agg(co.gender ORDER BY co.closing_rank DESC, co.closing_percentile ASC)
            FILTER (WHERE co.cap_round = $${pBaseRound}))[1] AS gender,
          (array_agg(co.closing_percentile ORDER BY co.closing_rank DESC, co.closing_percentile ASC)
            FILTER (WHERE co.cap_round = $${pBaseRound}))[1] AS cutoff_percentile,
          MAX(co.closing_rank) FILTER (WHERE co.cap_round = $${pBaseRound}) AS r1,
          MAX(co.closing_rank) FILTER (WHERE co.cap_round <= 3) AS r3,
          MAX(co.closing_rank) AS r4
        FROM cutoffs co
        WHERE ${seatConditions.join(' AND ')}
          AND co.closing_rank IS NOT NULL
        GROUP BY co.course_id, COALESCE(co.category, co.subquota)
      ),
      -- A college can list the same branch under several choice codes; they
      -- are one option to a student.
      options AS (
        SELECT DISTINCT ON (col.college_code, c.course_name, s.category)
          s.id, col.college_code, col.name AS college_name,
          c.course_name AS branch, s.category, s.gender,
          col.status AS college_status, s.cutoff_percentile, s.r1,
          MAX(s.r3) OVER seat AS r3,
          MAX(s.r4) OVER seat AS r4
        FROM seats s
        JOIN courses  c   ON c.id = s.course_id
        JOIN colleges col ON col.college_code = c.college_code
        ${courseWhere}
        WINDOW seat AS (PARTITION BY col.college_code, c.course_name, s.category)
        ORDER BY col.college_code, c.course_name, s.category,
                 s.r1 DESC NULLS LAST, s.cutoff_percentile ASC NULLS LAST
      ),
      tiered AS (
        SELECT o.*,
          CASE
            WHEN o.r1 >= $${pSafe}::int   THEN 'safe'
            WHEN o.r3 >= $${pTarget}::int THEN 'target'
            WHEN o.r4 >= $${pDream}::int  THEN 'dream'
          END AS tier
        FROM options o
        WHERE o.r1 IS NOT NULL
      ),
      ranked AS (
        SELECT
          t.*,
          row_number() OVER (
            PARTITION BY t.tier
            ORDER BY ABS(t.r1 - $${pRank}::int) ASC,
                     t.college_name ASC,
                     t.branch ASC
          ) AS tier_rank
        FROM tiered t
        WHERE t.tier IS NOT NULL
      )
      SELECT
        id, college_code, college_name, branch, category, gender,
        college_status, $${pBaseRound}::int AS cap_round,
        CASE $${pBaseRound}::int WHEN 1 THEN 'I' WHEN 2 THEN 'II' WHEN 3 THEN 'III' WHEN 4 THEN 'IV' END AS stage,
        r1 AS cutoff_rank, cutoff_percentile,
        CASE tier WHEN 'safe' THEN r1 WHEN 'target' THEN r3 ELSE r4 END AS reached_rank,
        $${pYear}::int AS year, tier
      FROM ranked
      WHERE tier_rank <= CASE tier WHEN 'safe' THEN ${SAFE_TIER_LIMIT} ELSE ${PER_TIER_LIMIT} END
      ORDER BY tier, tier_rank
    `;

    const result = await query(sql, values, { name: 'predictor.eligible' });
    return result.rows as CollegeOption[];
  }
}
