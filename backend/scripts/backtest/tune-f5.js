/**
 * Final F5 margins for production, plus the row-cap question.
 *   1. Walk-forward with a wider margin grid (multiyear.js had Target at the
 *      grid edge in every year).
 *   2. Same, with production's per-tier row cap applied.
 * Run from backend/:  node --max-old-space-size=6144 scripts/backtest/tune-f5.js
 */
const { loadCapAnalysis } = require('./lib/capAnalysisSource');
const { buildUniverse, rankGrid, BANDS } = require('./lib/data');
const { FORMULAS } = require('./lib/formulas');
const { makeStudents, scoreStudent, aggregate, evaluate, loss } = require('./lib/evaluate');
const F5 = FORMULAS.find((f) => f.id === 'F5');
const src = loadCapAnalysis();
const rowsByProfile = new Map();
const PAIRS = [[2019, 2020], [2020, 2021], [2021, 2022], [2022, 2023], [2023, 2024], [2024, 2025], [2025, 2026]]
  .map(([a, b]) => ({
    name: `${a}->${b}`,
    st: makeStudents(buildUniverse(src, { trainYear: a, testYear: b, rowsByProfile }),
      rankGrid(40, 300, Math.min(200000, Math.round(0.85 * src.meritSize[a]))), null),
  }));

const grid = [];
for (const ms of [0.2, 0.25, 0.3, 0.35, 0.4, 0.5])
  for (const mt of [-0.3, -0.25, -0.2, -0.15, -0.1, -0.05, 0, 0.05])
    for (const md of [0.4, 0.5, 0.6, 0.7]) grid.push({ ms, mt, md });

const fmt = (a, k) => BANDS.map((b) => (a[b.id][k] === null ? '-' : Math.round(a[b.id][k]))).join('/');
console.log('1. WALK-FORWARD, wider grid, no cap');
for (let k = 3; k <= PAIRS.length; k++) {
  const tune = PAIRS.slice(0, k).flatMap((p) => p.st);
  const scored = grid.map((p) => ({ p, l: loss(evaluate(tune, F5, p, {})).total })).sort((x, y) => x.l - y.l);
  const best = scored[0];
  const at = (q) => scored.find((s) => s.p.ms === q.ms && s.p.mt === q.mt && s.p.md === q.md);
  const out = k < PAIRS.length ? loss(evaluate(PAIRS[k].st, F5, best.p, {})).total.toFixed(1) : '(for 2027)';
  console.log(k < PAIRS.length ? PAIRS[k].name : '2026->2027', 'best', JSON.stringify(best.p), 'tune', best.l.toFixed(1), 'test', out,
    '| mt=-0.05,ms=.35,md=.6 tune', at({ ms: 0.35, mt: -0.05, md: 0.6 }).l.toFixed(1));
}

const capped = (order, cap, p) => (st) => {
  const r = st.rank;
  const list = F5.postProcess(st.options.map((o) => ({ o, tier: F5.classify(o, r, p) })).filter((x) => x.tier), st);
  const key = order === 'closest' ? (x) => Math.abs(x.o.c1 - r) : (x) => -x.o.c4;
  const take = (t) => {
    const xs = list.filter((x) => x.tier === t);
    if (t !== 'safe') xs.sort((a, b) => key(a) - key(b));
    return xs.slice(0, cap);
  };
  return scoreStudent(st, [...take('safe'), ...take('target'), ...take('dream')]);
};
console.log('\n2. ROW CAP, 4 test years pooled; columns are rank bands 0-5k/5-15k/15-40k/40-80k/80-200k');
const test = PAIRS.slice(3).flatMap((p) => p.st);
for (const p of [{ ms: 0.35, mt: -0.05, md: 0.6 }, { ms: 0.35, mt: -0.05, md: 0.5 }, { ms: 0.35, mt: -0.05, md: 0.4 }])
  for (const [order, cap] of [['closest', 200], ['likeliest', 200], ['closest', 400], ['closest', Infinity]]) {
    const a = aggregate(test, test.map(capped(order, cap, p)));
    console.log(`md=${p.md} cap=${cap} ${order}`.padEnd(28), 'score', loss(a).total.toFixed(1).padStart(5), 'safe', fmt(a, 'safeR1'), 'target', fmt(a, 'targetR3'),
      'dream', fmt(a, 'dreamR4'), 'best10', fmt(a, 'best10'), 'good', fmt(a, 'good'), 'len', fmt(a, 'medTotal'));
  }
const a0 = evaluate(test, 'PRODUCTION', {}, {});
console.log('production today'.padEnd(28), 'score', loss(a0).total.toFixed(1), 'safe', fmt(a0, 'safeR1'), 'target', fmt(a0, 'targetR3'), 'dream', fmt(a0, 'dreamR4'), 'best10', fmt(a0, 'best10'), 'good', fmt(a0, 'good'), 'len', fmt(a0, 'medTotal'));
