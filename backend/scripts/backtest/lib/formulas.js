/**
 * Candidate tiering formulas. Each one decides, for one option and one student
 * rank, whether the option is shown and in which tier, using TRAIN-year data
 * only:
 *   o.c1 = last year's Round I closing rank (what production uses)
 *   o.c3 = last year's loosest closing rank in Rounds I-III
 *   o.c4 = last year's loosest closing rank in Rounds I-IV
 * A larger closing rank = an easier seat. q = cutoff / rank, so q > 1 means
 * the seat closed BELOW the student last year (student would have got it).
 *
 * classify() returns 'safe' | 'target' | 'dream' | null (not shown).
 */

const cartesian = (spec) =>
  Object.entries(spec).reduce(
    (acc, [k, vals]) => acc.flatMap((p) => vals.map((v) => ({ ...p, [k]: v }))),
    [{}],
  );

/** Shared shape of the window formulas: window [r-h, r+h], zones 25/40/35. */
function windowClassify(c, r, hRaw) {
  const h = Math.round(hRaw);
  if (c < Math.max(1, r - h) || c > r + h) return null;
  if (c > r + Math.round(0.3 * h)) return 'safe';
  if (c >= r - Math.round(0.5 * h)) return 'target';
  return 'dream';
}

const F0b = {
  id: 'F0b',
  name: 'Current formula, loosest-pool fix',
  short: 'h = 50*sqrt(rank), zones 25/40/35; dedupe before the window',
  grid: [{}],
  classify(o, r) {
    if (o.c1 === null) return null;
    return windowClassify(o.c1, r, 50 * Math.sqrt(r));
  },
};

const F1 = {
  id: 'F1',
  name: 'Power-law window',
  short: 'h = k*10000*(rank/10000)^alpha, same 25/40/35 zones (alpha=1 is a pure percentage window)',
  grid: cartesian({
    alpha: [0.5, 0.6, 0.7, 0.8, 0.9, 1.0],
    k: [0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6],
  }),
  classify(o, r, p) {
    if (o.c1 === null) return null;
    return windowClassify(o.c1, r, p.k * 10000 * Math.pow(r / 10000, p.alpha));
  },
};

const F2 = {
  id: 'F2',
  name: 'Percentage-of-rank bands',
  short: 'q = cutoff/rank; Dream [dLo, tLo), Target [tLo, tHi], Safe (tHi, sHi]',
  grid: cartesian({
    dLo: [0.3, 0.4, 0.5, 0.6, 0.7, 0.8],
    tLo: [0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.0],
    tHi: [1.0, 1.05, 1.1, 1.15, 1.2, 1.3],
    sHi: [Infinity],
  }),
  classify(o, r, p) {
    if (o.c1 === null) return null;
    const q = o.c1 / r;
    if (q > p.sHi || q < p.dLo) return null;
    if (q > p.tHi) return 'safe';
    if (q >= p.tLo) return 'target';
    return 'dream';
  },
};

const F3 = {
  id: 'F3',
  name: 'Round-aware (your tier intent)',
  short:
    'Safe: last R-I cutoff > rank*(1+ms). Target: opened to rank*(1+mt) by last R-III. ' +
    'Dream: came within md of rank by last R-IV',
  grid: cartesian({
    ms: [0, 0.05, 0.1, 0.15, 0.2, 0.3],
    mt: [-0.05, 0, 0.05, 0.1, 0.2],
    md: [0.1, 0.2, 0.3, 0.5],
    dLo: [0.3, 0.5, 0.7],
    sHi: [Infinity],
  }),
  classify(o, r, p) {
    if (o.c1 === null) return null;
    const q1 = o.c1 / r;
    if (q1 > p.sHi) return null;
    if (q1 > 1 + p.ms) return 'safe';
    if (o.c3 / r >= 1 + p.mt) return 'target';
    if (o.c4 / r >= 1 - p.md && q1 >= p.dLo) return 'dream';
    return null;
  },
};

/**
 * F4: empirical probabilities. From training students it learns
 *   P(seat in this year's Round I   | rank band, last year's c1 / rank)
 *   P(seat by this year's Round III | rank band, last year's c3 / rank)
 *   P(seat by this year's Round IV  | rank band, last year's c4 / rank)
 * by binning ln(ratio), shrinking sparse bins toward the all-band bin and
 * forcing each curve to be non-decreasing in the ratio. Tiers are then
 * thresholds on those probabilities.
 */
const BIN_W = 0.05;
const LN_LO = -2;
const LN_HI = 2;
const NBINS = Math.round((LN_HI - LN_LO) / BIN_W);
const binOf = (ratio) => {
  const x = Math.min(LN_HI - 1e-9, Math.max(LN_LO, Math.log(ratio)));
  return Math.floor((x - LN_LO) / BIN_W);
};

/**
 * students: [{ rank, band, options: [...] }] from the TRAINING colleges only.
 * Every (student, option) pair is one sample: ratio -> did it happen.
 */
function fitProbModel(students, bandIds) {
  const pairs = {
    1: (o) => [o.c1, o.o1],
    3: (o) => [o.c3, o.o3],
    4: (o) => [o.c4, o.o4],
  };
  const curves = {};
  for (const which of ['1', '3', '4']) {
    const all = { n: new Float64Array(NBINS), k: new Float64Array(NBINS) };
    const per = {};
    for (const b of bandIds) per[b] = { n: new Float64Array(NBINS), k: new Float64Array(NBINS) };
    for (const s of students) {
      for (const o of s.options) {
        const [c, out] = pairs[which](o);
        if (!(c > 0)) continue;
        const i = binOf(c / s.rank);
        const hit = out !== null && out >= s.rank ? 1 : 0;
        all.n[i] += 1; all.k[i] += hit;
        per[s.band].n[i] += 1; per[s.band].k[i] += hit;
      }
    }
    const monotone = (arr) => {
      for (let i = 1; i < arr.length; i++) if (arr[i] < arr[i - 1]) arr[i] = arr[i - 1];
      return arr;
    };
    const allP = monotone(Array.from(all.n, (n, i) => (all.k[i] + 1) / (n + 2)));
    curves[which] = {};
    for (const b of bandIds) {
      const P = Array.from(per[b].n, (n, i) => (per[b].k[i] + 10 * allP[i]) / (n + 10));
      curves[which][b] = monotone(P);
    }
  }
  return curves;
}

const F4 = {
  id: 'F4',
  name: 'Calibrated probability',
  short: 'Learned P(seat by Round I / III / IV); Safe P1 >= pS, Target P3 >= pT, Dream P4 >= pD',
  needsModel: true,
  grid: cartesian({
    pS: [0.85, 0.9, 0.95],
    pT: [0.4, 0.5, 0.6, 0.7],
    pD: [0.02, 0.05, 0.1],
    sHi: [Infinity],
  }),
  classify(o, r, p, ctx) {
    if (o.c1 === null) return null;
    const q1 = o.c1 / r;
    if (q1 > p.sHi) return null;
    const m = ctx.model;
    const b = ctx.band;
    if (m['1'][b][binOf(q1)] >= p.pS) return 'safe';
    if (m['3'][b][binOf(o.c3 / r)] >= p.pT) return 'target';
    if (m['4'][b][binOf(o.c4 / r)] >= p.pD) return 'dream';
    return null;
  },
  /**
   * Guarantee the backup: if fewer than 5 options reach pS, promote the
   * likeliest remaining ones (by P1, only seats that closed below the student
   * last year) into Safe.
   */
  postProcess(list, student, p, ctx) {
    const MIN_SAFE = 5;
    const safeCount = list.filter((x) => x.tier === 'safe').length;
    if (safeCount >= MIN_SAFE) return list;
    const inSafe = new Set(list.filter((x) => x.tier === 'safe').map((x) => x.o));
    const extra = student.options
      .filter((o) => !inSafe.has(o) && o.c1 > student.rank)
      .map((o) => ({ o, p1: this.probabilities(o, student.rank, ctx).p1 }))
      .sort((a, b) => b.p1 - a.p1)
      .slice(0, MIN_SAFE - safeCount);
    const promote = new Set(extra.map((x) => x.o));
    const kept = list.filter((x) => !promote.has(x.o));
    const promoted = extra.map((x) => ({ o: x.o, tier: 'safe' }));
    // keep closest-first order for Safe
    const all = [...kept, ...promoted];
    const r = student.rank;
    const safe = all.filter((x) => x.tier === 'safe').sort((a, b) => Math.abs(a.o.c1 - r) - Math.abs(b.o.c1 - r));
    return [...safe, ...all.filter((x) => x.tier !== 'safe')];
  },
  probabilities(o, r, ctx) {
    const m = ctx.model;
    const b = ctx.band;
    return {
      p1: m['1'][b][binOf(o.c1 / r)],
      p3: m['3'][b][binOf(o.c3 / r)],
      p4: m['4'][b][binOf(o.c4 / r)],
    };
  },
};

/**
 * F5: your round rule (F3) with fixed safety margins, the shape F4 learned,
 * but as three plain lines that are the same at every rank:
 *   Safe   : last year's Round I cutoff went at least ms past your rank   c1 >= r*(1+ms)
 *   Target : by last year's Round III it reached your rank (+mt)          c3 >= r*(1+mt)
 *   Dream  : by last year's Round IV it got within md of your rank        c4 >= r*(1-md)
 * Same backup guarantee as F4: if fewer than 5 Safe, the 5 options whose
 * Round I cutoff went furthest past the student's rank become Safe.
 */
function minSafeFallback(list, student) {
  const MIN_SAFE = 5;
  const r = student.rank;
  const safeCount = list.filter((x) => x.tier === 'safe').length;
  if (safeCount >= MIN_SAFE) return list;
  const inSafe = new Set(list.filter((x) => x.tier === 'safe').map((x) => x.o));
  const promote = new Set(
    student.options
      .filter((o) => !inSafe.has(o) && o.c1 > r)
      .sort((a, b) => b.c1 - a.c1)
      .slice(0, MIN_SAFE - safeCount),
  );
  const all = [
    ...list.filter((x) => !promote.has(x.o)),
    ...[...promote].map((o) => ({ o, tier: 'safe' })),
  ];
  const safe = all.filter((x) => x.tier === 'safe').sort((a, b) => Math.abs(a.o.c1 - r) - Math.abs(b.o.c1 - r));
  return [...safe, ...all.filter((x) => x.tier !== 'safe')];
}

function marginClassify(o, r, p) {
  if (o.c1 === null) return null;
  if (o.c1 >= r * (1 + p.ms)) return 'safe';
  if (o.c3 >= r * (1 + p.mt)) return 'target';
  if (o.c4 >= r * (1 - p.md)) return 'dream';
  return null;
}

const F5 = {
  id: 'F5',
  name: 'Round rule with fixed margins (tuned)',
  short: 'Safe: R-I cutoff ≥ rank×(1+ms). Target: R-III cutoff ≥ rank×(1+mt). Dream: R-IV cutoff ≥ rank×(1−md)',
  grid: cartesian({
    ms: [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.6, 0.7, 0.8],
    mt: [-0.05, -0.02, 0, 0.02, 0.05, 0.08],
    md: [0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.6, 0.7],
  }),
  classify: marginClassify,
  postProcess: minSafeFallback,
};

/** F5 with margins read off F4's learned lines BEFORE F5 was tuned: no tuning at all. */
const F5r = {
  id: 'F5r',
  name: 'Round rule with fixed margins (untuned: +25% / 0% / −40%)',
  short: 'Safe: R-I cutoff ≥ rank×1.25. Target: R-III cutoff ≥ rank. Dream: R-IV cutoff ≥ rank×0.6',
  grid: [{ ms: 0.25, mt: 0, md: 0.4 }],
  classify: marginClassify,
  postProcess: minSafeFallback,
};

module.exports = { FORMULAS: [F0b, F1, F2, F3, F4, F5, F5r], fitProbModel };
