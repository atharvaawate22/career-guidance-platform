/**
 * Lowest ranks: "Round I cutoff >= 1.35 x rank" can run past the end of the
 * merit list, so nothing is Safe. Are seats that closed near the END of last
 * year's list (tau x list size) safe for those students?
 * Also: F5 exactly as shipped (no "at least 5 Safe" fallback), 4 test years.
 */
const { loadCapAnalysis } = require('./lib/capAnalysisSource');
const { buildUniverse, rankGrid, BANDS } = require('./lib/data');
const { FORMULAS } = require('./lib/formulas');
const { makeStudents, evaluate, loss } = require('./lib/evaluate');
const F5 = FORMULAS.find((f) => f.id === 'F5');
const P = { ms: 0.35, mt: -0.05, md: 0.6 };
const src = loadCapAnalysis(); const cache = new Map();
const tail = {}; const all = [];
for (const [tr, te] of [[2022, 2023], [2023, 2024], [2024, 2025], [2025, 2026]]) {
  const M = src.meritSize[tr]; const U = buildUniverse(src, { trainYear: tr, testYear: te, rowsByProfile: cache });
  all.push(...makeStudents(U, rankGrid(40, 300, Math.min(200000, Math.round(0.85 * M))), null));
  for (const s of makeStudents(U, rankGrid(12, Math.round(M / 1.35), Math.round(0.97 * src.meritSize[te])), null)) {
    const any = s.options.some((o) => o.o1 !== null && o.o1 >= s.rank);
    const a = (tail[`${tr}->${te}`] ??= { n: 0, possible: 0, noSafe: 0 }); a.n++; if (any) a.possible++;
    if (!s.options.some((o) => o.c1 >= 1.35 * s.rank)) a.noSafe++;
    for (const tau of [0.85, 0.9, 0.95]) {
      const xs = s.options.filter((o) => o.c1 >= s.rank && o.c1 >= tau * M);
      const t = (a[`tau${tau}`] ??= [0, 0]); for (const o of xs) { t[1]++; if (o.o1 !== null && o.o1 >= s.rank) t[0]++; }
    }
  }
}
for (const [k, a] of Object.entries(tail)) console.log(k, `students ${a.n}, no Safe at all ${a.noSafe}, a Round I seat existed for ${a.possible} |`, [0.85, 0.9, 0.95].map((t) => `tau ${t}: ${a['tau' + t][1] ? Math.round(100 * a['tau' + t][0] / a['tau' + t][1]) : '-'}% of ${a['tau' + t][1]}`).join(', '));
const f = (x, k) => BANDS.map((b) => Math.round(x[b.id][k])).join('/');
for (const [n, F] of [['F5 with fallback', F5], ['F5 as shipped (no fallback)', { ...F5, postProcess: null }]]) {
  const a = evaluate(all, F, P, {});
  console.log(n.padEnd(28), 'score', loss(a).total.toFixed(1), 'safe', f(a, 'safeR1'), 'backup', f(a, 'backup'), 'anySeatR1', f(a, 'anyR1'), 'no-Safe students', BANDS.map((b) => `${a[b.id].noSafe}/${a[b.id].students}`).join(' '));
}
