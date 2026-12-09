/**
 * Two things the main backtest does not cover, for the production F5 margins:
 *   A. percentile input (converted with LAST year's percentile->rank pairs, as
 *      estimateRankFromPercentile does) versus the student's real rank;
 *   B. what the "at least 5 Safe" fallback really labels as Safe, with and
 *      without a branch filter.
 * Run from backend/:  node --max-old-space-size=6144 scripts/backtest/check-f5-inputs.js
 */
const { loadCapAnalysis } = require('./lib/capAnalysisSource');
const { buildUniverse, rankGrid, BANDS } = require('./lib/data');
const { FORMULAS } = require('./lib/formulas');
const { makeStudents } = require('./lib/evaluate');
const F5 = FORMULAS.find((f) => f.id === 'F5');
const P = { ms: 0.35, mt: -0.05, md: 0.6 };
const src = loadCapAnalysis();
const cache = new Map();

/** Sorted, de-duplicated (percentile, rank) pairs of a year's Round I Stage I. */
function pairs(y) {
  const m = new Map();
  for (const r of src.rows) if (r.y === y && r.r === 1 && r.st === 'I' && r.cp) m.set(r.cr, r.cp);
  return [...m].map(([rank, pct]) => ({ rank, pct })).sort((a, b) => a.rank - b.rank);
}
const interp = (xs, kx, ky, x) => {
  // xs sorted by kx ascending
  if (x <= xs[0][kx]) return xs[0][ky];
  if (x >= xs[xs.length - 1][kx]) return xs[xs.length - 1][ky];
  let lo = 0; let hi = xs.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m][kx] <= x) lo = m; else hi = m; }
  const a = xs[lo]; const b = xs[hi];
  return b[kx] === a[kx] ? a[ky] : a[ky] + ((b[ky] - a[ky]) * (x - a[kx])) / (b[kx] - a[kx]);
};

const YEARS = [[2022, 2023], [2023, 2024], [2024, 2025], [2025, 2026]];
const acc = {};
const bump = (k, band, hit) => { const a = ((acc[k] ??= {})[band] ??= [0, 0]); a[0] += hit ? 1 : 0; a[1] += 1; };
const ratios = {};
for (const [tr, te] of YEARS) {
  const st = makeStudents(buildUniverse(src, { trainYear: tr, testYear: te, rowsByProfile: cache }),
    rankGrid(40, 300, Math.min(200000, Math.round(0.85 * src.meritSize[tr]))), null);
  const test = pairs(te);
  const trainByPct = pairs(tr).sort((a, b) => a.pct - b.pct);
  const growth = src.meritSize[te] / src.meritSize[tr];
  const modes = { rank: (r) => r, percentile: (r) => interp(trainByPct, 'pct', 'rank', interp(test, 'rank', 'pct', r)) };
  modes['percentile x list growth'] = (r) => modes.percentile(r) * growth;
  for (const s of st) {
    (ratios[`${tr}->${te}`] ??= []).push(modes.percentile(s.rank) / s.rank);
    for (const [mode, f] of Object.entries(modes)) {
      const eff = f(s.rank);
      const safe = [];
      for (const o of s.options) {
        const t = F5.classify(o, eff, P);
        if (t === 'safe') safe.push(o);
        else if (t === 'target') bump(`${mode} | target by R3`, s.band, o.o3 !== null && o.o3 >= s.rank);
        else if (t === 'dream') bump(`${mode} | dream by R4`, s.band, o.o4 !== null && o.o4 >= s.rank);
      }
      safe.sort((a, b) => a.c1 - b.c1);
      for (const o of safe.slice(0, 15)) bump(`${mode} | safe R1`, s.band, o.o1 !== null && o.o1 >= s.rank);
    }
    // B. fallback, unfiltered and filtered to each branch name the student could pick
    const groups = { all: s.options };
    for (const b of ['Computer Engineering', 'Mechanical Engineering', 'Civil Engineering']) groups[b] = s.options.filter((o) => o.b === b);
    for (const [g, options] of Object.entries(groups)) {
      const base = options.map((o) => ({ o, tier: F5.classify(o, s.rank, P) })).filter((x) => x.tier);
      const was = new Map(base.map((x) => [x.o, x.tier]));
      const label = g === 'all' ? 'no filter' : 'one-branch filter';
      for (const x of F5.postProcess(base, { ...s, options }))
        if (x.tier === 'safe') bump(`${label} | ${was.get(x.o) === 'safe' ? 'real Safe' : 'PROMOTED to Safe'}`, s.band, x.o.o1 !== null && x.o.o1 >= s.rank);
    }
  }
}
for (const [k, v] of Object.entries(ratios)) { v.sort((a, b) => a - b); console.log(k, 'converted rank / real rank, median', v[v.length >> 1].toFixed(2)); }
console.log('\n% that really opened (count); bands', BANDS.map((b) => b.label.replace('Rank ', '')).join(' | '));
for (const [k, v] of Object.entries(acc)) console.log(k.padEnd(42), BANDS.map((b) => (v[b.id] ? `${Math.round((100 * v[b.id][0]) / v[b.id][1])}% (${v[b.id][1]})` : '-').padEnd(12)).join(' '));
