/**
 * Percentile input: which merit-list growth factor should production apply?
 *
 * A percentile is converted to a rank on LAST year's merit list, but F5's
 * margins were tuned on this year's real ranks, which run 13-26% larger
 * because more students sit the exam. This checks, walk-forward, factors that
 * are known before CAP starts:
 *   - none (production today)
 *   - median growth of all earlier years
 *   - median of the last 3 earlier years
 *   - the real growth (only known once the new merit list is out)
 * Run from backend/:  node --max-old-space-size=6144 scripts/backtest/check-percentile-growth.js
 */
const { loadCapAnalysis } = require('./lib/capAnalysisSource');
const { buildUniverse, rankGrid, BANDS } = require('./lib/data');
const { FORMULAS } = require('./lib/formulas');
const { makeStudents } = require('./lib/evaluate');
const F5 = FORMULAS.find((f) => f.id === 'F5');
const P = { ms: 0.35, mt: -0.05, md: 0.6 };
const src = loadCapAnalysis();
const cache = new Map();

function pairs(y) {
  const m = new Map();
  for (const r of src.rows) if (r.y === y && r.r === 1 && r.st === 'I' && r.cp) m.set(r.cr, r.cp);
  return [...m].map(([rank, pct]) => ({ rank, pct })).sort((a, b) => a.rank - b.rank);
}
const interp = (xs, kx, ky, x) => {
  if (x <= xs[0][kx]) return xs[0][ky];
  if (x >= xs[xs.length - 1][kx]) return xs[xs.length - 1][ky];
  let lo = 0; let hi = xs.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m][kx] <= x) lo = m; else hi = m; }
  const a = xs[lo]; const b = xs[hi];
  return b[kx] === a[kx] ? a[ky] : a[ky] + ((b[ky] - a[ky]) * (x - a[kx])) / (b[kx] - a[kx]);
};
const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); const n = s.length; return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const growth = (y) => src.meritSize[y] / src.meritSize[y - 1];

const acc = {};
const bump = (k, band, hit) => { const a = ((acc[k] ??= {})[band] ??= [0, 0]); a[0] += hit ? 1 : 0; a[1] += 1; };
const used = {};
for (const [tr, te] of [[2022, 2023], [2023, 2024], [2024, 2025], [2025, 2026]]) {
  const past = []; for (let y = 2020; y <= tr; y++) past.push(growth(y));
  const factors = {
    'rank input (reference)': null,
    'percentile, no growth (today)': 1,
    'percentile x median of earlier years': median(past),
    'percentile x median of last 3 years': median(past.slice(-3)),
    'percentile x real growth (hindsight)': growth(te),
  };
  used[`${tr}->${te}`] = Object.fromEntries(Object.entries(factors).filter(([, v]) => v).map(([k, v]) => [k.replace('percentile x ', ''), v.toFixed(3)]));
  const st = makeStudents(buildUniverse(src, { trainYear: tr, testYear: te, rowsByProfile: cache }),
    rankGrid(40, 300, Math.min(200000, Math.round(0.85 * src.meritSize[tr]))), null);
  const test = pairs(te);
  const trainByPct = pairs(tr).sort((a, b) => a.pct - b.pct);
  for (const s of st) {
    const pct = interp(test, 'rank', 'pct', s.rank);
    for (const [mode, f] of Object.entries(factors)) {
      const eff = f === null ? s.rank : interp(trainByPct, 'pct', 'rank', pct) * f;
      const safe = [];
      for (const o of s.options) {
        const t = F5.classify(o, eff, P);
        if (t === 'safe') safe.push(o);
        else if (t === 'target') bump(`${mode} | Target by R3`, s.band, o.o3 !== null && o.o3 >= s.rank);
        else if (t === 'dream') bump(`${mode} | Dream by R4`, s.band, o.o4 !== null && o.o4 >= s.rank);
      }
      safe.sort((a, b) => a.c1 - b.c1);
      for (const o of safe.slice(0, 15)) bump(`${mode} | Safe R1`, s.band, o.o1 !== null && o.o1 >= s.rank);
    }
  }
}
console.log('Factors used per test year:', JSON.stringify(used, null, 1));
console.log('\n% that really opened; bands', BANDS.map((b) => b.label.replace('Rank ', '')).join(' | '));
for (const tier of ['Safe R1', 'Target by R3', 'Dream by R4'])
  for (const [k, v] of Object.entries(acc)) if (k.endsWith(tier))
    console.log(k.padEnd(60), BANDS.map((b) => (v[b.id] ? `${Math.round((100 * v[b.id][0]) / v[b.id][1])}%` : '-').padStart(5)).join(' '));
