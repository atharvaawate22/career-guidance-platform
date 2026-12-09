/**
 * An in-memory copy of the production predictor's eligibility + tiering
 * logic, for offline backtests. Production stays untouched.
 *
 * Mirrors, line for line in behaviour:
 *   - utils/cutoffFilters.ts            buildCategoryCondition / buildGenderCondition
 *   - predictor.repository.ts           getEligibleColleges (filter -> window ->
 *                                       DISTINCT ON dedupe -> tier -> per-tier cap)
 *   - predictor.service.ts              getDynamicThresholds (h = 50 * sqrt(rank))
 *
 * verifyFidelity.ts checks this copy against the real repository query.
 */

const SOCIAL_CATEGORIES = new Set([
  'OPEN', 'SC', 'ST', 'VJ', 'NT1', 'NT2', 'NT3', 'OBC', 'SEBC',
]);

/** Same as production PER_TIER_LIMIT (config/constants.ts). */
const PER_TIER_LIMIT = 200;

/** buildCategoryCondition, as a row predicate. */
function categoryMatches(row, category, includeTfws) {
  const base = (cat) => {
    if (SOCIAL_CATEGORIES.has(cat)) return row.cat === cat && row.sq === null;
    if (cat === 'EWS' || cat === 'TFWS' || cat === 'ORPHAN') return row.sq === cat;
    if (cat === 'MI') return row.sq === 'MINORITY';
    if (cat.startsWith('PWD_') || cat.startsWith('DEF_')) {
      return row.sq === cat.slice(0, 3) && row.cat === cat.slice(4);
    }
    return true; // unknown token: production adds no condition
  };
  if (!category) return true;
  if (includeTfws && category !== 'TFWS') return base(category) || row.sq === 'TFWS';
  return base(category);
}

/** buildGenderCondition: male/all exclude ladies-only seats (NULL kept). */
function genderMatches(row, gender) {
  const g = gender ? gender.trim().toLowerCase() : undefined;
  if (g === 'male' || g === 'all') return row.g !== 'L';
  return true;
}

function profileMatches(row, profile) {
  if (!categoryMatches(row, profile.category, !!profile.includeTfws)) return false;
  if (!genderMatches(row, profile.gender)) return false;
  if (profile.branches && profile.branches.length && !profile.branches.includes(row.bg)) return false;
  if (profile.cities && profile.cities.length && !profile.cities.includes(row.city)) return false;
  return true;
}

/** The DISTINCT ON key: college_name, branch (course_name), COALESCE(category, subquota). */
function optionKey(row) {
  return `${row.cn}\u0001${row.b}\u0001${row.cat ?? row.sq}`;
}

/** getDynamicThresholds from predictor.service.ts. */
function productionThresholds(rank) {
  const h = Math.round(50 * Math.sqrt(rank));
  return {
    targetAbove: Math.round(0.5 * h),
    targetBelow: Math.round(0.3 * h),
    floorGap: h,
    ceilGap: h,
  };
}

/**
 * Exact production behaviour for one student: rows of ONE year and ONE round
 * (already profile-filtered), window applied BEFORE the dedupe (as the SQL
 * WHERE clause does), dedupe keeps the highest closing rank (ties: lowest
 * percentile), then tiering and the per-tier cap by closeness.
 *
 * Returns [{ key, cr, tier }].
 */
function productionPredict(rowsForYearRound, rank) {
  const t = productionThresholds(rank);
  const lo = Math.max(1, rank - t.ceilGap);
  const hi = rank + t.floorGap;

  const best = new Map();
  for (const row of rowsForYearRound) {
    if (row.cr < lo || row.cr > hi) continue;
    const k = optionKey(row);
    const cur = best.get(k);
    if (
      !cur ||
      row.cr > cur.cr ||
      (row.cr === cur.cr && (row.cp ?? Infinity) < (cur.cp ?? Infinity))
    ) {
      best.set(k, row);
    }
  }

  const out = [];
  for (const [key, row] of best) {
    let tier;
    if (row.cr > rank + t.targetBelow) tier = 'safe';
    else if (row.cr >= rank - t.targetAbove) tier = 'target';
    else tier = 'dream';
    out.push({ key, cr: row.cr, tier, cn: row.cn, b: row.b });
  }
  return capPerTier(out, rank);
}

/** The `ranked` CTE: row_number() per tier by |cr - rank|, college, branch; keep <= limit. */
function capPerTier(options, rank, limit = PER_TIER_LIMIT) {
  const byTier = { safe: [], target: [], dream: [] };
  for (const o of options) byTier[o.tier].push(o);
  const kept = [];
  for (const tier of ['safe', 'target', 'dream']) {
    byTier[tier].sort(
      (a, b) =>
        Math.abs(a.cr - rank) - Math.abs(b.cr - rank) ||
        (a.cn < b.cn ? -1 : a.cn > b.cn ? 1 : 0) ||
        (a.b < b.b ? -1 : a.b > b.b ? 1 : 0),
    );
    kept.push(...byTier[tier].slice(0, limit));
  }
  return kept;
}

module.exports = {
  PER_TIER_LIMIT,
  profileMatches,
  optionKey,
  productionThresholds,
  productionPredict,
  capPerTier,
};
