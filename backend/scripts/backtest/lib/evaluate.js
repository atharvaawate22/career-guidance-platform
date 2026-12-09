/**
 * Scoring: run a formula for every simulated student, compare the list with
 * what really happened in the test year, aggregate by rank band.
 *
 * What a tier promises (your intent), and how it is checked:
 *   Safe   -> seat in Round I                      (per option: test o1 >= rank)
 *   Target -> seat by Round II or III              (per option: test o3 >= rank)
 *   Dream  -> long shot, maybe by Round IV / spot  (per option: test o4 >= rank)
 * Per student:
 *   Backup worked   -> at least one Safe option really opened in Round I
 *   Any seat in R-I -> at least one listed option (any tier) opened in Round I
 *   Best-10 kept    -> of the 10 most competitive options the student could
 *                      really get (by Round IV), how many the list showed.
 *                      This is the "never cut a good college" check.
 *   Good kept       -> same, over ALL gettable options that closed at or above
 *                      the student's rank last year.
 */
const { BANDS, bandOf } = require('./data');
const { productionPredict } = require('./predictorCopy');

/**
 * Safe options a student is shown (closest to their rank first). The backup
 * only needs a handful; the weaker Safe tail beyond this adds length, and if
 * it were scored it would inflate "Safe -> seat R-I" with trivially safe
 * colleges. Every formula, production included, is scored on the same 15.
 */
const SAFE_SHOWN = 15;

const GOALS = {
  safeR1: { min: 90 },
  targetR3: { min: 60, max: 90 },
  dreamR4: { min: 3, max: 25 },
  backup: { min: 98 },
  best10: { min: 95 },
};

function cmpCloseness(r) {
  return (a, b) =>
    Math.abs(a.c1 - r) - Math.abs(b.c1 - r) ||
    (a.cn < b.cn ? -1 : a.cn > b.cn ? 1 : 0) ||
    (a.b < b.b ? -1 : a.b > b.b ? 1 : 0);
}

/** fold: null = all colleges, 0/1 = only that fold's colleges. */
function makeStudents(universe, ranks, fold) {
  const students = [];
  for (const u of universe) {
    const pool = u.options.filter((o) => o.c1 !== null && (fold === null || o.fold === fold));
    if (pool.length === 0) continue; // category did not exist that year (e.g. SEBC 2020-23)
    const rows = u.trainR1Rows.filter((row) => fold === null || u.byKey.get(
      `${row.cn}\u0001${row.b}\u0001${row.cat ?? row.sq}`).fold === fold);
    for (const rank of ranks) {
      const options = pool.slice().sort(cmpCloseness(rank));
      const gettable = options.filter((o) => o.o4 !== null && o.o4 >= rank);
      const best10 = new Set(gettable.slice().sort((a, b) => a.c1 - b.c1).slice(0, 10));
      const good = new Set(gettable.filter((o) => o.c1 <= rank));
      // A Round I backup was possible at all (in hindsight) only if some
      // option really opened to this rank in Round I.
      const r1Possible = options.some((o) => o.o1 !== null && o.o1 >= rank);
      students.push({
        profile: u.profile.id, rank, band: bandOf(rank), options, rows, u,
        best10, good, nGettable: gettable.length, r1Possible,
      });
    }
  }
  return students;
}

function listFor(student, formula, params, ctxBase) {
  if (formula === 'PRODUCTION') {
    return productionPredict(student.rows, student.rank).map((x) => ({
      o: student.u.byKey.get(x.key), tier: x.tier,
    }));
  }
  // No per-tier row cap for candidates: a cap ordered by closeness drops the
  // MOST competitive Dream colleges first, which is exactly what must not happen.
  const ctx = { ...ctxBase, band: student.band };
  let out = [];
  for (const o of student.options) {
    const tier = formula.classify(o, student.rank, params, ctx);
    if (tier) out.push({ o, tier });
  }
  if (formula.postProcess) out = formula.postProcess(out, student, params, ctx);
  return out;
}

function scoreStudent(student, list, safeLimit = SAFE_SHOWN) {
  const r = student.rank;
  const s = {
    n: { safe: 0, target: 0, dream: 0 },
    hit: { safeR1: 0, targetR1: 0, targetR3: 0, dreamR1: 0, dreamR4: 0 },
    backup: false, anyR1: false, best10Kept: 0, goodKept: 0,
  };
  const listed = new Set();
  // Safe shown closest-first, so a display cap keeps the strongest Safe options.
  for (const { o, tier } of list) {
    if (tier === 'safe' && s.n.safe >= safeLimit) continue;
    listed.add(o);
    s.n[tier] += 1;
    const r1 = o.o1 !== null && o.o1 >= r;
    const r3 = o.o3 !== null && o.o3 >= r;
    const r4 = o.o4 !== null && o.o4 >= r;
    if (r1) s.anyR1 = true;
    if (tier === 'safe') { if (r1) { s.hit.safeR1 += 1; s.backup = true; } }
    else if (tier === 'target') { if (r1) s.hit.targetR1 += 1; if (r3) s.hit.targetR3 += 1; }
    else { if (r1) s.hit.dreamR1 += 1; if (r4) s.hit.dreamR4 += 1; }
  }
  for (const o of student.best10) if (listed.has(o)) s.best10Kept += 1;
  for (const o of student.good) if (listed.has(o)) s.goodKept += 1;
  return s;
}

const pct = (a, b) => (b > 0 ? (100 * a) / b : null);
const quantile = (arr, q) => {
  if (!arr.length) return null;
  const s = arr.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

function aggregate(students, scores) {
  const res = {};
  for (const band of BANDS) {
    const idx = students.map((st, i) => i).filter((i) => students[i].band === band.id);
    const tot = { safe: 0, target: 0, dream: 0 };
    const hit = { safeR1: 0, targetR1: 0, targetR3: 0, dreamR1: 0, dreamR4: 0 };
    let backup = 0; let anyR1 = 0; let b10k = 0; let b10n = 0; let gk = 0; let gn = 0;
    const sizes = []; const safeSizes = []; let withSafe = 0; let noTarget = 0; let noDream = 0;
    for (const i of idx) {
      const s = scores[i];
      for (const t of ['safe', 'target', 'dream']) tot[t] += s.n[t];
      for (const k of Object.keys(hit)) hit[k] += s.hit[k];
      if (s.backup) backup += 1;
      if (s.anyR1) anyR1 += 1;
      if (s.n.safe > 0) withSafe += 1;
      if (s.n.target === 0) noTarget += 1;
      if (s.n.dream === 0) noDream += 1;
      b10k += s.best10Kept; b10n += students[i].best10.size;
      gk += s.goodKept; gn += students[i].good.size;
      sizes.push(s.n.safe + s.n.target + s.n.dream);
      safeSizes.push(s.n.safe);
    }
    // Students for whom no Round I seat existed at all are excluded from the
    // backup denominators: no list can save them.
    const savableIdx = idx.filter((i) => students[i].r1Possible);
    const savable = savableIdx.length;
    backup = savableIdx.filter((i) => scores[i].backup).length;
    anyR1 = savableIdx.filter((i) => scores[i].anyR1).length;
    res[band.id] = {
      students: idx.length,
      safeR1: pct(hit.safeR1, tot.safe),
      targetR1: pct(hit.targetR1, tot.target),
      targetR3: pct(hit.targetR3, tot.target),
      dreamR1: pct(hit.dreamR1, tot.dream),
      dreamR4: pct(hit.dreamR4, tot.dream),
      backup: pct(backup, savable),
      anyR1: pct(anyR1, savable),
      best10: pct(b10k, b10n),
      good: pct(gk, gn),
      medSafe: quantile(safeSizes, 0.5),
      medTarget: quantile(students.length ? idx.map((i) => scores[i].n.target) : [], 0.5),
      medDream: quantile(idx.map((i) => scores[i].n.dream), 0.5),
      medTotal: quantile(sizes, 0.5),
      p90Total: quantile(sizes, 0.9),
      minSafe: safeSizes.length ? Math.min(...safeSizes) : null,
      noSafe: idx.length - withSafe,
      noTargetPct: pct(noTarget, idx.length),
      noDreamPct: pct(noDream, idx.length),
    };
  }
  return res;
}

/** Goal shortfall in percentage points (0 = goal met), plus a list-length cost. */
function loss(agg, lengthScale = 1) {
  const gap = (v, g) => {
    if (v === null) return 30; // an empty tier fails its promise outright
    return Math.max(0, (g.min ?? -Infinity) - v) + Math.max(0, v - (g.max ?? Infinity));
  };
  const perBand = BANDS.map((b) => {
    const a = agg[b.id];
    return (
      gap(a.safeR1, GOALS.safeR1) +
      gap(a.targetR3, GOALS.targetR3) +
      gap(a.dreamR4, GOALS.dreamR4) +
      2 * gap(a.backup, GOALS.backup) +
      2 * gap(a.best10, GOALS.best10) +
      ((a.medTotal ?? 0) * lengthScale) / 50 +
      // Your design needs all three tiers on screen.
      0.3 * (a.noTargetPct ?? 0) +
      0.15 * (a.noDreamPct ?? 0)
    );
  });
  const mean = perBand.reduce((x, y) => x + y, 0) / perBand.length;
  return { total: mean + 0.5 * Math.max(...perBand), perBand };
}

function evaluate(students, formula, params, ctx, opts = {}) {
  const scores = students.map((st) => scoreStudent(st, listFor(st, formula, params, ctx), opts.safeLimit));
  return aggregate(students, scores);
}

module.exports = { SAFE_SHOWN, GOALS, makeStudents, evaluate, loss, listFor, scoreStudent, aggregate };
