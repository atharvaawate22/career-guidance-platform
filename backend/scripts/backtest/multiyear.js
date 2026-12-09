/**
 * Multi-year, out-of-year predictor backtest (walk-forward).
 *
 * Data: the cleaned 2019-2026 CET Cell cutoffs from cap-cutoff-analysis
 * (lib/capAnalysisSource.js), not the CETHub DB.
 *
 * For each test pair (train year -> test year) from 2022->2023 onward:
 *   1. every formula's parameters are tuned ONLY on the earlier year pairs,
 *   2. then scored once on the test pair, which it never saw.
 * That is how the predictor is really used: margins fixed from past years,
 * applied to a new admission year.
 *
 * Each candidate formula is run two ways:
 *   raw    - last year's cutoff ranks as published (what production does)
 *   scaled - last year's cutoff ranks multiplied by merit-list growth
 *            (this year's merit list size / last year's), because the same
 *            seat closes at a higher rank number when more students sit the exam.
 *            The merit list is published before CAP Round I, so this is known
 *            at prediction time.
 *
 * Run from backend/:  node scripts/backtest/multiyear.js
 * Writes docs/predictor-backtest/MULTIYEAR.md and multiyear.json.
 */
const fs = require('fs');
const path = require('path');
const { loadCapAnalysis } = require('./lib/capAnalysisSource');
const { buildUniverse, rankGrid, BANDS } = require('./lib/data');
const { FORMULAS, fitProbModel } = require('./lib/formulas');
const { SAFE_SHOWN, GOALS, makeStudents, evaluate, loss } = require('./lib/evaluate');

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);
const bandIds = BANDS.map((b) => b.id);

const PAIRS = [
  [2019, 2020], [2020, 2021], [2021, 2022], [2022, 2023],
  [2023, 2024], [2024, 2025], [2025, 2026],
];
const FIRST_TEST = 3; // test on 2022->2023 and later; earlier pairs only train

const byId = Object.fromEntries(FORMULAS.map((f) => [f.id, f]));
// [label, formula, variant]
const CANDIDATES = [
  ['F0', 'PRODUCTION', 'raw'],
  ['F0b·scaled', byId.F0b, 'scaled'],
  ['F2', byId.F2, 'raw'],
  ['F2·scaled', byId.F2, 'scaled'],
  ['F3', byId.F3, 'raw'],
  ['F3·scaled', byId.F3, 'scaled'],
  ['F4', byId.F4, 'raw'],
  ['F4·scaled', byId.F4, 'scaled'],
  ['F5', byId.F5, 'raw'],
  ['F5·scaled', byId.F5, 'scaled'],
  ['F5r', byId.F5r, 'raw'],
];

function main() {
  const src = loadCapAnalysis();
  log(`${src.rows.length} cutoff rows, merit list sizes ${JSON.stringify(src.meritSize)}`);
  const rowsByProfile = new Map();

  const pairData = PAIRS.map(([train, test]) => {
    const growth = src.meritSize[test] / src.meritSize[train];
    const ranks = rankGrid(40, 300, Math.min(200000, Math.round(0.85 * src.meritSize[train])));
    const raw = makeStudents(buildUniverse(src, { trainYear: train, testYear: test, rowsByProfile }), ranks, null);
    const scaled = makeStudents(buildUniverse(src, { trainYear: train, testYear: test, scale: growth, rowsByProfile }), ranks, null);
    log(`${train}->${test}: growth x${growth.toFixed(3)}, ${raw.length} students, ranks up to ${ranks[ranks.length - 1]}`);
    return { train, test, growth, raw, scaled };
  });

  // ONLY=F5,F5·scaled limits the run (results then go to MULTIYEAR-partial.md).
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  const results = [];
  for (const [label, formula, variant] of CANDIDATES.filter(([l]) => !only || only.includes(l))) {
    const perTest = [];
    for (let k = FIRST_TEST; k < pairData.length; k++) {
      const test = pairData[k];
      const testStudents = test[variant];
      if (formula === 'PRODUCTION') {
        const agg = evaluate(testStudents, 'PRODUCTION', {}, {});
        perTest.push({ pair: `${test.train}→${test.test}`, params: {}, agg, loss: loss(agg) });
        continue;
      }
      const tuneStudents = pairData.slice(0, k).flatMap((p) => p[variant]);
      const ctxTune = formula.needsModel ? { model: fitProbModel(tuneStudents, bandIds) } : {};
      let best = null;
      for (const params of formula.grid) {
        const l = loss(evaluate(tuneStudents, formula, params, ctxTune)).total;
        if (!best || l < best.loss) best = { params, loss: l };
      }
      const agg = evaluate(testStudents, formula, best.params, ctxTune);
      perTest.push({ pair: `${test.train}→${test.test}`, params: best.params, agg, loss: loss(agg) });
    }
    const mean = perTest.reduce((s, p) => s + p.loss.total, 0) / perTest.length;
    results.push({ label, name: formula === 'PRODUCTION' ? 'Current production predictor' : formula.name, variant, perTest, mean });
    log(`${label} done: mean out-of-year score ${mean.toFixed(1)}`);
  }

  writeReport(results, pairData);
}

/* ------------------------------ report ------------------------------ */

const f0 = (v) => (v === null || v === undefined ? '—' : `${Math.round(v)}`);
const ok = (v, g) => v !== null && v !== undefined && (g.min === undefined || v >= g.min) && (g.max === undefined || v <= g.max);
const mark = (v, g) => (v === null || v === undefined ? '—' : `${Math.round(v)}%${ok(v, g) ? '' : ' ✗'}`);
const fmtParams = (p) => {
  const e = Object.entries(p).filter(([k]) => k !== 'sHi');
  return e.length ? e.map(([k, v]) => `${k}=${v}`).join(', ') : '(fixed)';
};
const avg = (xs) => {
  const v = xs.filter((x) => x !== null && x !== undefined);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

function writeReport(results, pairData) {
  const tests = pairData.slice(FIRST_TEST);
  const ranked = results.slice().sort((a, b) => a.mean - b.mean);
  const L = [];
  L.push('# Predictor backtest across years (walk-forward)');
  L.push('');
  L.push('Generated by `backend/scripts/backtest/multiyear.js`. Data: cleaned official CET Cell cutoffs for 2019–2026 from `cap-cutoff-analysis` (504,610 rows, Maharashtra State, HU/OHU and Minority seats). It matches CETHub\'s own database exactly for 2025 and 2026.');
  L.push('');
  L.push('## The test');
  L.push('');
  L.push(`- **Out-of-year.** For each test year, every formula's margins are tuned **only on earlier years**, then scored once on the next year. Test pairs: ${tests.map((t) => `${t.train}→${t.test}`).join(', ')}. Earlier pairs (from 2019→2020) are used only for tuning.`);
  L.push(`- Same simulated students and scoring as [RESULTS.md](RESULTS.md): 13 category/gender profiles × 40 ranks (from 300 up to 85% of that year's merit list, max 2,00,000), rank input. Safe is judged on the ${SAFE_SHOWN} Safe options closest to the student's rank.`);
  L.push('- Years with fewer rounds (2020 and 2021 had 2, 2019 and 2022–24 had 3): "by Round III/IV" means "by the final round".');
  L.push('- **raw** = last year\'s cutoff ranks as published (what production does). **scaled** = last year\'s cutoff ranks × merit-list growth (this year\'s merit list size ÷ last year\'s), which is known before CAP Round I.');
  L.push('');
  L.push('| Pair | Merit list growth |');
  L.push('|---|---|');
  for (const p of pairData) L.push(`| ${p.train}→${p.test} | ×${p.growth.toFixed(2)} |`);
  L.push('');

  L.push('## Ranking (lower score is better)');
  L.push('');
  L.push('| # | Formula | Mean out-of-year score | ' + tests.map((t) => `${t.train}→${t.test}`).join(' | ') + ' | Margins chosen for each test year |');
  L.push('|---|---|---|' + tests.map(() => '---').join('|') + '|---|');
  ranked.forEach((r, i) => {
    L.push(`| ${i + 1} | **${r.label}** ${r.name} | ${r.mean.toFixed(1)} | ` + r.perTest.map((p) => p.loss.total.toFixed(1)).join(' | ') + ` | ${r.perTest.map((p) => fmtParams(p.params)).join(' / ')} |`);
  });
  L.push('');

  const metrics = [
    ['safeR1', 'Safe → seat in Round I', GOALS.safeR1],
    ['targetR3', 'Target → seat by Round III (or final)', GOALS.targetR3],
    ['dreamR4', 'Dream → seat by Round IV (or final)', GOALS.dreamR4],
    ['backup', 'Backup worked (≥1 Safe opened in Round I)', GOALS.backup],
    ['best10', 'Best-10 gettable colleges kept on the list', GOALS.best10],
  ];
  L.push('## Side by side: average over the test years (worst year in brackets)');
  L.push('');
  for (const [key, title, goal] of metrics) {
    const g = `${goal.min !== undefined ? `≥ ${goal.min}%` : ''}${goal.max !== undefined ? ` and ≤ ${goal.max}%` : ''}`;
    L.push(`**${title}** (goal ${g})`);
    L.push('');
    L.push('| Formula | ' + BANDS.map((b) => b.label).join(' | ') + ' |');
    L.push('|---|' + BANDS.map(() => '---').join('|') + '|');
    for (const r of ranked) {
      L.push(`| ${r.label} | ` + BANDS.map((b) => {
        const vals = r.perTest.map((p) => p.agg[b.id][key]);
        const a = avg(vals);
        const present = vals.filter((v) => v !== null && v !== undefined);
        if (!present.length) return '—';
        // worst = furthest from the goal
        const dist = (v) => Math.max(0, (goal.min ?? -Infinity) - v) + Math.max(0, v - (goal.max ?? Infinity));
        const worst = present.reduce((w, v) => (dist(v) > dist(w) ? v : w), present[0]);
        return `${mark(a, goal)} (${f0(worst)})`;
      }).join(' | ') + ' |');
    }
    L.push('');
  }
  L.push(`**Median list length** (${SAFE_SHOWN} Safe + all Target + all Dream), average over the test years`);
  L.push('');
  L.push('| Formula | ' + BANDS.map((b) => b.label).join(' | ') + ' |');
  L.push('|---|' + BANDS.map(() => '---').join('|') + '|');
  for (const r of ranked) {
    L.push(`| ${r.label} | ` + BANDS.map((b) => f0(avg(r.perTest.map((p) => p.agg[b.id].medTotal)))).join(' | ') + ' |');
  }
  L.push('');

  L.push('## Every test year, every band');
  L.push('');
  for (const r of ranked) {
    L.push(`### ${r.label}: ${r.name}`);
    L.push('');
    for (const p of r.perTest) {
      L.push(`**${p.pair}**, score ${p.loss.total.toFixed(1)}, margins ${fmtParams(p.params)}`);
      L.push('');
      L.push('| Rank band | Students | Safe → R-I | Target → by R-III | Dream → by R-IV | Backup | Best-10 kept | Median list (S/T/D) |');
      L.push('|---|---|---|---|---|---|---|---|');
      for (const b of BANDS) {
        const a = p.agg[b.id];
        if (!a.students) continue;
        L.push(`| ${b.label} | ${a.students} | ${mark(a.safeR1, GOALS.safeR1)} | ${mark(a.targetR3, GOALS.targetR3)} | ${mark(a.dreamR4, GOALS.dreamR4)} | ${mark(a.backup, GOALS.backup)} | ${mark(a.best10, GOALS.best10)} | ${f0(a.medSafe)}/${f0(a.medTarget)}/${f0(a.medDream)} = ${f0(a.medTotal)} |`);
      }
      L.push('');
    }
  }

  L.push('## Limits');
  L.push('');
  L.push('- "Merit list size" here is the highest closing rank seen that year, a close stand-in for the published merit list count. Production should use the official count.');
  L.push('- "Seat by round N" assumes the student listed the option and kept floating. Other students\' choices are not simulated.');
  L.push('- Like production, each option uses its loosest cutoff across seat pools; home university is not used.');
  L.push('- All India seats are not in this dataset; none of the simulated profiles use them.');
  L.push('');

  const outDir = path.join(__dirname, '..', '..', '..', 'docs', 'predictor-backtest');
  const base = process.env.ONLY ? 'MULTIYEAR-partial' : 'MULTIYEAR';
  fs.writeFileSync(path.join(outDir, `${base}.md`), L.join('\n'));
  fs.writeFileSync(path.join(outDir, `${base.toLowerCase()}.json`), JSON.stringify({ pairs: pairData.map(({ train, test, growth }) => ({ train, test, growth })), results }, null, 1));
  log('Wrote MULTIYEAR.md');
}

main();
