/**
 * Predictor formula backtest: predict 2026 admissions from 2025 cutoffs with
 * each candidate formula, score against what really happened in 2026.
 *
 * Run from backend/ (after snapshot.ts):
 *   node scripts/backtest/run.js
 *
 * Writes docs/predictor-backtest/RESULTS.md and results.json at the repo root.
 *
 * Tuning is honest about overfitting: colleges are split into two halves.
 * Each formula's parameters are tuned on one half and scored on the other
 * (and the other way round); the "held-out" numbers are what the formula did
 * on colleges it never saw. "Full" numbers are tuned and scored on everything.
 */
const fs = require('fs');
const path = require('path');
const { loadSnapshot, buildUniverse, rankGrid, BANDS, TRAIN_YEAR, TEST_YEAR } = require('./lib/data');
const { FORMULAS, fitProbModel } = require('./lib/formulas');
const { SAFE_SHOWN, GOALS, makeStudents, evaluate, loss } = require('./lib/evaluate');

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

function tune(formula, students, ctx, lengthScale) {
  let best = null;
  for (const params of formula.grid) {
    const agg = evaluate(students, formula, params, ctx);
    const l = loss(agg, lengthScale).total;
    if (!best || l < best.loss) best = { params, loss: l, agg };
  }
  return best;
}

const bandIds = BANDS.map((b) => b.id);
const ctxFor = (formula, trainStudents) =>
  formula.needsModel ? { model: fitProbModel(trainStudents, bandIds) } : {};

function averageAgg(a, b) {
  const out = {};
  for (const id of bandIds) {
    out[id] = {};
    for (const k of Object.keys(a[id])) {
      const x = a[id][k]; const y = b[id][k];
      out[id][k] = x === null || y === null ? (x ?? y) : (x + y) / 2;
    }
  }
  return out;
}

function main() {
  const snapshot = loadSnapshot();
  const universe = buildUniverse(snapshot);
  const ranks = rankGrid();
  const all = makeStudents(universe, ranks, null);
  const half = [makeStudents(universe, ranks, 0), makeStudents(universe, ranks, 1)];
  log(`${all.length} simulated students (${universe.length} profiles x ${ranks.length} ranks), snapshot ${snapshot.takenAt}`);

  const results = [];

  // Production, exactly as deployed (window applied before the pool dedupe).
  {
    const full = evaluate(all, 'PRODUCTION', {}, {});
    const held = averageAgg(evaluate(half[0], 'PRODUCTION', {}, {}), evaluate(half[1], 'PRODUCTION', {}, {}));
    results.push({
      id: 'F0', name: 'Current production predictor', short: 'h = 50*sqrt(rank), zones 25/40/35 (exact copy)',
      params: {}, full, held, fullLoss: loss(full), heldLoss: loss(held, 2), gridSize: 1,
    });
    log('F0 production done');
  }

  for (const f of FORMULAS) {
    const heldAggs = [];
    const chosen = [];
    for (const [trainIdx, testIdx] of [[0, 1], [1, 0]]) {
      const ctx = ctxFor(f, half[trainIdx]);
      const best = tune(f, half[trainIdx], ctx, 2);
      chosen.push(best.params);
      heldAggs.push(evaluate(half[testIdx], f, best.params, ctx));
    }
    const ctxAll = ctxFor(f, all);
    const bestAll = tune(f, all, ctxAll, 1);
    const held = averageAgg(heldAggs[0], heldAggs[1]);
    results.push({
      id: f.id, name: f.name, short: f.short, params: bestAll.params, foldParams: chosen,
      full: bestAll.agg, held, fullLoss: loss(bestAll.agg), heldLoss: loss(held, 2),
      gridSize: f.grid.length, ctxAll,
    });
    log(`${f.id} done (${f.grid.length} parameter sets)`);
  }

  // How short can the Safe list be? Cap the shown Safe options (closest first)
  // for the best formula and check the backup still works.
  const ranked = results.slice().sort((a, b) => a.heldLoss.total - b.heldLoss.total);
  const winner = ranked[0];
  const winnerF = FORMULAS.find((f) => f.id === winner.id);
  const safeCaps = [];
  if (winnerF) {
    for (const cap of [5, 10, 15, 20, 30, Infinity]) {
      safeCaps.push({ cap, agg: evaluate(all, winnerF, winner.params, winner.ctxAll, { safeLimit: cap }) });
    }
  }

  // Can Target/Dream be shortened without losing good colleges? Sort each
  // tier best-college-first (lowest last-year cutoff first) and show only N.
  const tdCaps = [];
  if (winnerF) {
    const { listFor, scoreStudent, aggregate } = require('./lib/evaluate');
    for (const n of [25, 50, 75, 100, 150, Infinity]) {
      const scores = all.map((st) => {
        const list = listFor(st, winnerF, winner.params, winner.ctxAll);
        const safe = list.filter((x) => x.tier === 'safe');
        const pick = (tier) => list.filter((x) => x.tier === tier)
          .sort((a, b) => a.o.c1 - b.o.c1).slice(0, n);
        return scoreStudent(st, [...safe, ...pick('target'), ...pick('dream')]);
      });
      tdCaps.push({ n, agg: aggregate(all, scores) });
    }
  }

  writeReport({ results, ranked, winner, safeCaps, tdCaps, students: all.length, ranks, snapshot });
  log('done');
}

/* ------------------------------ report ------------------------------ */

const f0 = (v) => (v === null || v === undefined ? '—' : `${Math.round(v)}`);
const f1 = (v) => (v === null || v === undefined ? '—' : v.toFixed(1));
const goalMark = (v, g) => {
  if (v === null || v === undefined) return '—';
  const ok = (g.min === undefined || v >= g.min) && (g.max === undefined || v <= g.max);
  return `${Math.round(v)}%${ok ? '' : ' ✗'}`;
};
const fmtParams = (p) => {
  const e = Object.entries(p);
  return e.length ? e.map(([k, v]) => `${k}=${v === Infinity ? '∞' : v}`).join(', ') : '(fixed)';
};

function bandTable(agg) {
  const head =
    '| Rank band | Safe → seat R-I | Target → seat by R-III | Dream → seat by R-IV | Backup worked | Best-10 kept | All good kept | Students with no Target / no Dream | Median list (S/T/D = total) | 90th pct list |\n' +
    '|---|---|---|---|---|---|---|---|---|---|\n';
  return head + BANDS.map((b) => {
    const a = agg[b.id];
    return `| ${b.label} | ${goalMark(a.safeR1, GOALS.safeR1)} | ${goalMark(a.targetR3, GOALS.targetR3)} | ${goalMark(a.dreamR4, GOALS.dreamR4)} | ${goalMark(a.backup, GOALS.backup)} | ${goalMark(a.best10, GOALS.best10)} | ${f0(a.good)}% | ${f0(a.noTargetPct)}% / ${f0(a.noDreamPct)}% | ${f0(a.medSafe)}/${f0(a.medTarget)}/${f0(a.medDream)} = ${f0(a.medTotal)} | ${f0(a.p90Total)} |`;
  }).join('\n');
}

function writeReport({ results, ranked, winner, safeCaps, tdCaps, students, ranks, snapshot }) {
  const outDir = path.join(__dirname, '..', '..', '..', 'docs', 'predictor-backtest');
  fs.mkdirSync(outDir, { recursive: true });

  const lines = [];
  lines.push('# Predictor formula backtest');
  lines.push('');
  lines.push(`Generated by \`backend/scripts/backtest/run.js\` from a snapshot taken ${snapshot.takenAt.slice(0, 10)}. ` +
    `Production code is unchanged: every formula here runs on an offline copy of the predictor ` +
    `(\`lib/predictorCopy.js\`), which \`verifyFidelity.ts\` checked against the live query (56/56 requests identical).`);
  lines.push('');
  lines.push('## The test');
  lines.push('');
  lines.push(`- **Predict ${TEST_YEAR} from ${TRAIN_YEAR}.** Each formula sees only ${TRAIN_YEAR} cutoffs (production sees only Round I; F3/F4 may also use ${TRAIN_YEAR} Rounds II–IV). It is scored against what really happened in ${TEST_YEAR}.`);
  lines.push(`- **${students} simulated students**: 13 category/gender profiles (OPEN, OBC, SEBC, SC, ST, VJ, NT1-3, EWS, TFWS; OPEN and OBC also female) × ${ranks.length} ranks from ${ranks[0]} to ${ranks[ranks.length - 1].toLocaleString('en-IN')}, rank input, no filters.`);
  lines.push('- **What each tier promises** (your design) and the goal used:');
  lines.push(`  - Safe → a seat in Round I. Goal ≥ ${GOALS.safeR1.min}% of Safe options really open in Round I.`);
  lines.push(`  - Target → a seat by Round II or III. Goal ${GOALS.targetR3.min}–${GOALS.targetR3.max}% open by Round III (high chance, but not a sure thing).`);
  lines.push(`  - Dream → near impossible, needs luck in Round IV / spot. Goal ${GOALS.dreamR4.min}–${GOALS.dreamR4.max}% open by Round IV.`);
  lines.push(`  - Backup worked → the student had at least one Safe option that opened in Round I. Goal ≥ ${GOALS.backup.min}%.`);
  lines.push(`  - Best-10 kept → of the 10 most competitive colleges the student could really get (by Round IV), how many were on the list. This is the "never drop a good college to shorten the list" check. Goal ≥ ${GOALS.best10.min}%.`);
  lines.push('  - All good kept → share of every gettable option that closed at or above the student\'s rank last year that the list showed.');
  lines.push(`- **Safe is scored on the ${SAFE_SHOWN} Safe options closest to the student's rank**, for every formula including production. That is the backup a student would really put in the option form; the weaker Safe tail beyond it only adds length and would inflate the Safe number with trivially safe colleges. List sizes below count those ${SAFE_SHOWN} Safe plus every Target and Dream.`);
  lines.push('- **No row cap for the candidates.** Production keeps at most 200 per tier, closest first, which drops the most competitive Dream colleges first; the candidates are scored without it, so lengths are honest.');
  lines.push('- **Score** (lower is better): percentage points missed on each goal (backup and best-10 count double), plus a small cost for list length (1 point per 50 options) and for empty tiers (0.3 point per % of students with no Target, 0.15 per % with no Dream), averaged over the five rank bands plus half the worst band, so a formula cannot win by being good at one end only.');
  lines.push('- **Held-out** = parameters tuned on half the colleges and scored on the other half (both ways). This is the number to trust; "full" is tuned and scored on everything and is optimistic. List sizes on held-out halves are about half the real size, so use the full table for lengths.');
  lines.push('');
  lines.push('## Ranking');
  lines.push('');
  lines.push('| # | Formula | Held-out score | Full score | Parameters (full data) | Same parameters chosen on both halves? |');
  lines.push('|---|---|---|---|---|---|');
  ranked.forEach((r, i) => {
    const stable = r.foldParams
      ? (JSON.stringify(r.foldParams[0]) === JSON.stringify(r.foldParams[1]) ? 'yes' : `no: ${fmtParams(r.foldParams[0])} / ${fmtParams(r.foldParams[1])}`)
      : 'n/a';
    lines.push(`| ${i + 1} | **${r.id}** ${r.name} | ${f1(r.heldLoss.total)} | ${f1(r.fullLoss.total)} | ${fmtParams(r.params)} | ${stable} |`);
  });
  lines.push('');
  lines.push('✗ in the tables below marks a goal that was missed.');
  lines.push('');

  // Side-by-side, one metric at a time (held-out numbers).
  const metrics = [
    ['safeR1', 'Safe → seat in Round I', GOALS.safeR1],
    ['targetR3', 'Target → seat by Round III', GOALS.targetR3],
    ['dreamR4', 'Dream → seat by Round IV', GOALS.dreamR4],
    ['backup', 'Backup worked (≥1 Safe opened in Round I)', GOALS.backup],
    ['best10', 'Best-10 gettable colleges kept on the list', GOALS.best10],
  ];
  lines.push('## Side by side (held-out colleges)');
  lines.push('');
  for (const [key, title, goal] of metrics) {
    const g = `${goal.min !== undefined ? `≥ ${goal.min}%` : ''}${goal.max !== undefined ? ` and ≤ ${goal.max}%` : ''}`;
    lines.push(`**${title}** (goal ${g})`);
    lines.push('');
    lines.push('| Formula | ' + BANDS.map((b) => b.label).join(' | ') + ' |');
    lines.push('|---|' + BANDS.map(() => '---').join('|') + '|');
    for (const r of ranked) {
      lines.push(`| ${r.id} | ` + BANDS.map((b) => goalMark(r.held[b.id][key], goal)).join(' | ') + ' |');
    }
    lines.push('');
  }
  lines.push(`**Median list length, full data** (${SAFE_SHOWN} Safe + all Target + all Dream)`);
  lines.push('');
  lines.push('| Formula | ' + BANDS.map((b) => b.label).join(' | ') + ' |');
  lines.push('|---|' + BANDS.map(() => '---').join('|') + '|');
  for (const r of ranked) {
    lines.push(`| ${r.id} | ` + BANDS.map((b) => `${f0(r.full[b.id].medTotal)} (T ${f0(r.full[b.id].medTarget)}, D ${f0(r.full[b.id].medDream)})`).join(' | ') + ' |');
  }
  lines.push('');

  for (const r of results) {
    lines.push(`## ${r.id}: ${r.name}`);
    lines.push('');
    lines.push(`${r.short}. Parameter sets tried: ${r.gridSize}. Chosen: ${fmtParams(r.params)}.`);
    lines.push('');
    lines.push('**Full data (real list sizes):**');
    lines.push('');
    lines.push(bandTable(r.full));
    lines.push('');
    lines.push('**Held-out colleges (the honest accuracy numbers):**');
    lines.push('');
    lines.push(bandTable(r.held));
    lines.push('');
  }

  if (safeCaps.length) {
    lines.push(`## Shortening the list without losing good colleges (${winner.id})`);
    lines.push('');
    lines.push('How many Safe options does the backup really need? Safe options are shown closest to the student\'s rank first, so a smaller number drops only the *weakest* Safe colleges. Dream and Target are never trimmed, so the best-10 numbers cannot fall. "all" = every Safe option the formula finds.');
    lines.push('');
    lines.push('| Safe options shown | ' + BANDS.map((b) => `${b.label}: backup / median total`).join(' | ') + ' |');
    lines.push('|---|' + BANDS.map(() => '---').join('|') + '|');
    for (const { cap, agg } of safeCaps) {
      lines.push(`| ${cap === Infinity ? 'all' : cap} | ` + BANDS.map((b) => `${f0(agg[b.id].backup)}% / ${f0(agg[b.id].medTotal)}`).join(' | ') + ' |');
    }
    lines.push('');
  }

  if (tdCaps && tdCaps.length) {
    lines.push(`## Shortening Target and Dream, best college first (${winner.id})`);
    lines.push('');
    lines.push(`Each tier sorted by last year's cutoff, most competitive college first, and only the first N shown (${SAFE_SHOWN} Safe as always). The cut removes the *least* competitive Target/Dream options. Full data.`);
    lines.push('');
    lines.push('| N per tier | ' + BANDS.map((b) => `${b.label}: best-10 / all good kept / median total`).join(' | ') + ' |');
    lines.push('|---|' + BANDS.map(() => '---').join('|') + '|');
    for (const { n, agg } of tdCaps) {
      lines.push(`| ${n === Infinity ? 'all' : n} | ` + BANDS.map((b) => `${f0(agg[b.id].best10)}% / ${f0(agg[b.id].good)}% / ${f0(agg[b.id].medTotal)}`).join(' | ') + ' |');
    }
    lines.push('');
  }

  lines.push('## Limits');
  lines.push('');
  lines.push(`- One year pair (${TRAIN_YEAR}→${TEST_YEAR}). The held-out split is across colleges, not across years, so a year-wide shift is not tested. Loading 2022–2024 cutoffs would allow a true out-of-year test.`);
  lines.push('- "Seat by round N" is an upper bound: it assumes the student listed the option and kept floating; other students\' choices and preference order are not simulated.');
  lines.push('- Like production, each option uses the loosest cutoff across allotment pools (home / other university / state), which is optimistic for students outside a college\'s home university. Production accepts `homeUniversity` but does not use it.');
  lines.push('- Options with no Round I cutoff last year (new courses, seats only filled in later rounds) cannot be predicted by any formula and are left out of the gettable sets.');
  lines.push('- Rank input only; the percentile→rank conversion adds its own error and is not tested here.');
  lines.push('');

  fs.writeFileSync(path.join(outDir, 'RESULTS.md'), lines.join('\n'));
  const json = results.map(({ ctxAll, ...rest }) => rest);
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ generatedFrom: snapshot.takenAt, results: json, safeCaps }, (k, v) => (v === Infinity ? 'Infinity' : v), 2));
  log(`Wrote ${path.join(outDir, 'RESULTS.md')}`);
}

main();
