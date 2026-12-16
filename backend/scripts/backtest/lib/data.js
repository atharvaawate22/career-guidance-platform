/**
 * Builds the backtest universe from the snapshot:
 *   - simulated students (profile x rank),
 *   - per profile, every predictable option with its TRAIN-year cutoffs
 *     (what the predictor may look at) and its TEST-year outcomes (what
 *     really happened, used only for scoring).
 *
 * Train/test convention: predict TEST_YEAR admissions from TRAIN_YEAR data,
 * exactly as production predicts 2027 from 2026.
 *
 * Option identity = the production DISTINCT ON key (college name, course name,
 * COALESCE(category, subquota)). Cutoff per option per round = the loosest
 * (highest) closing rank across allotment pools, again as production does.
 * "By round N" = the loosest cutoff seen in any round <= N.
 */
const fs = require('fs');
const path = require('path');
const { profileMatches, optionKey } = require('./predictorCopy');

const DEFAULT_TRAIN_YEAR = 2025;
const DEFAULT_TEST_YEAR = 2026;
// Kept for the single-pair report (run.js).
const TRAIN_YEAR = DEFAULT_TRAIN_YEAR;
const TEST_YEAR = DEFAULT_TEST_YEAR;

/** Categories a student can pick on the site (rank-input mode, no filters). */
const PROFILES = [
  { id: 'OPEN-M', category: 'OPEN', gender: 'Male' },
  { id: 'OPEN-F', category: 'OPEN', gender: 'Female' },
  { id: 'OBC-M', category: 'OBC', gender: 'Male' },
  { id: 'OBC-F', category: 'OBC', gender: 'Female' },
  { id: 'SEBC-M', category: 'SEBC', gender: 'Male' },
  { id: 'SC-M', category: 'SC', gender: 'Male' },
  { id: 'ST-M', category: 'ST', gender: 'Male' },
  { id: 'VJ-M', category: 'VJ', gender: 'Male' },
  { id: 'NT1-M', category: 'NT1', gender: 'Male' },
  { id: 'NT2-M', category: 'NT2', gender: 'Male' },
  { id: 'NT3-M', category: 'NT3', gender: 'Male' },
  { id: 'EWS-M', category: 'EWS', gender: 'Male' },
  { id: 'TFWS-M', category: 'TFWS', gender: 'Male' },
];

/** 40 ranks, geometrically spaced from 300 to 200,000. */
function rankGrid(n = 40, lo = 300, hi = 200000) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(Math.round(lo * Math.pow(hi / lo, i / (n - 1))));
  }
  return out;
}

const BANDS = [
  { id: 'A', label: 'Rank 300 - 5k', lo: 0, hi: 5000 },
  { id: 'B', label: 'Rank 5k - 15k', lo: 5000, hi: 15000 },
  { id: 'C', label: 'Rank 15k - 40k', lo: 15000, hi: 40000 },
  { id: 'D', label: 'Rank 40k - 80k', lo: 40000, hi: 80000 },
  { id: 'E', label: 'Rank 80k - 200k', lo: 80000, hi: Infinity },
];
const bandOf = (rank) => BANDS.find((b) => rank >= b.lo && rank < b.hi).id;

/** Stable 0/1 fold per college, for out-of-college cross-validation. */
function foldOf(collegeCode) {
  let h = 2166136261;
  for (const ch of String(collegeCode)) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 2;
}

function loadSnapshot() {
  const file = path.join(__dirname, '..', '.data', 'cutoffs-snapshot.json');
  if (!fs.existsSync(file)) {
    throw new Error(`No snapshot at ${file}. Run scripts/backtest/snapshot.ts first.`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

/**
 * cfg.trainYear / cfg.testYear: the year pair (default 2025 -> 2026).
 * cfg.scale: multiply every train-year cutoff rank by this factor before any
 *   formula sees it (merit-list growth adjustment). Production (F0) always
 *   uses the raw train rows; scaling only affects the candidate formulas.
 * cfg.rowsByProfile: optional cache Map(profileId -> rows) to avoid
 *   re-filtering 500k rows for every year pair.
 */
function buildUniverse(snapshot, cfg = {}) {
  const TRAIN_YEAR = cfg.trainYear ?? DEFAULT_TRAIN_YEAR;
  const TEST_YEAR = cfg.testYear ?? DEFAULT_TEST_YEAR;
  const scale = cfg.scale ?? 1;
  const universe = [];
  for (const profile of PROFILES) {
    let rows = cfg.rowsByProfile && cfg.rowsByProfile.get(profile.id);
    if (!rows) {
      rows = snapshot.rows.filter((r) => profileMatches(r, profile));
      if (cfg.rowsByProfile) cfg.rowsByProfile.set(profile.id, rows);
    }
    const trainR1Rows = rows.filter((r) => r.y === TRAIN_YEAR && r.r === 1);

    const opts = new Map();
    const get = (row) => {
      const k = optionKey(row);
      let o = opts.get(k);
      if (!o) {
        o = {
          key: k, cn: row.cn, b: row.b, cc: row.cc, fold: foldOf(row.cc),
          c: [null, null, null, null, null], // train loosest cutoff by round 1..4
          o: [null, null, null, null, null], // test  loosest cutoff by round 1..4
        };
        opts.set(k, o);
      }
      return o;
    };
    for (const row of rows) {
      if (row.y !== TRAIN_YEAR && row.y !== TEST_YEAR) continue;
      const o = get(row);
      const arr = row.y === TRAIN_YEAR ? o.c : o.o;
      if (arr[row.r] === null || row.cr > arr[row.r]) arr[row.r] = row.cr;
    }
    const options = [];
    for (const o of opts.values()) {
      const cum = (arr, n) => {
        let m = null;
        for (let i = 1; i <= n; i++) if (arr[i] !== null && (m === null || arr[i] > m)) m = arr[i];
        return m;
      };
      // "By round 3/4" = loosest seen up to that round, so in years with
      // fewer rounds it is simply the final round.
      const sc = (v) => (v === null ? null : v * scale);
      o.c1 = sc(o.c[1]);
      o.c3 = sc(cum(o.c, 3));
      o.c4 = sc(cum(o.c, 4));
      o.o1 = o.o[1];
      o.o2 = cum(o.o, 2);
      o.o3 = cum(o.o, 3);
      o.o4 = cum(o.o, 4);
      options.push(o);
    }
    universe.push({ profile, trainR1Rows, options, byKey: new Map(options.map((o) => [o.key, o])) });
  }
  return universe;
}

module.exports = {
  TRAIN_YEAR, TEST_YEAR, PROFILES, BANDS, bandOf, rankGrid, foldOf,
  loadSnapshot, buildUniverse,
};
