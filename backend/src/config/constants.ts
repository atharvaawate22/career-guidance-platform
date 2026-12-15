/**
 * Shared application constants.
 *
 * Centralised here so that controllers, services, and repositories all
 * reference the same values instead of duplicating magic numbers.
 */

/** The cutoff / predictor year currently active for public-facing queries. */
export const ACTIVE_CUTOFF_YEAR = Number(
  process.env.ACTIVE_CUTOFF_YEAR || '2026',
);

/**
 * The predictor's base CAP round: the one its Safe tier is judged on, and the
 * one its percentile-to-rank estimate uses. Round 1 has the most complete
 * coverage. Target and Dream also look at the later rounds.
 */
export const ACTIVE_CAP_ROUND = Number(process.env.ACTIVE_CAP_ROUND || '1');

/**
 * Expected merit-list growth from ACTIVE_CUTOFF_YEAR to the admission year in
 * progress. A percentile is converted to a rank on last year's merit list, but
 * this year's list is longer (13-26% a year since 2020), so the same
 * percentile sits at a larger rank. The tier margins were tuned on real ranks,
 * so the estimate is scaled up by this factor.
 *
 * Default 1.14 = median growth of the last three years (2024: 1.26, 2025: 1.14,
 * 2026: 1.13), which in a walk-forward test came within a point of the real
 * growth (docs/predictor-backtest). Once the new merit list is published, set
 * PERCENTILE_RANK_GROWTH to (new list size / last year's list size). Invalid or
 * non-positive values fall back to the default.
 */
export const PERCENTILE_RANK_GROWTH = (() => {
  const v = Number(process.env.PERCENTILE_RANK_GROWTH);
  return Number.isFinite(v) && v > 0 ? v : 1.14;
})();

/**
 * The year whose CAP *schedule* (registration/choice-filling/allotment dates)
 * the chatbot quotes. Deliberately separate from ACTIVE_CUTOFF_YEAR: cutoff
 * data is intentionally a year behind (last year's closing percentiles are
 * used to predict this year's admissions), but the schedule the chatbot
 * quotes must be for the admission cycle actually in progress right now —
 * conflating the two would have the bot quoting last year's CAP dates.
 * Defaults to the current calendar year; override if a cycle spans a
 * year boundary in a way the default gets wrong.
 */
export const ACTIVE_CAP_SCHEDULE_YEAR = Number(
  process.env.ACTIVE_CAP_SCHEDULE_YEAR || new Date().getFullYear(),
);

/**
 * Maximum number of array filter values accepted in a single request.
 * Applied to branches, cities, minority_types, minority_groups, etc.
 * Prevents clients from generating unbounded SQL via massive arrays.
 * There are ~98 distinct branch_group values today (a single "quick group"
 * like Computer & Allied already spans 30), so this needs real headroom
 * above the raw filter counts, not just the current dataset size.
 */
export const MAX_FILTER_ARRAY_LENGTH = 120;

/**
 * Rows the predictor returns per tier, closest to the student's rank first.
 *
 * Safe needs few (5-10 already secure a Round I seat), so it stops at one page
 * of results; what is cut is always the weakest end. For Target and Dream
 * the limit is a safety valve, not a trim: past rank 80,000 a 200-row cap hid
 * most of the best colleges students really got (36% kept, against 97%
 * uncapped; see docs/predictor-backtest). The largest real tier on 2026 data
 * is about 1,100 rows.
 */
export const SAFE_TIER_LIMIT = 100;
export const PER_TIER_LIMIT = 1200;
