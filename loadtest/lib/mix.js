// Request mix shared by the k6 scripts AND the Node size-measurement script.
// Plain ES module with no k6 imports so both runtimes can load it.
//
// Every builder takes a `rnd` function returning [0, 1), so k6 (Math.random)
// and Node (a seeded PRNG, for repeatable samples) draw from the same mix.

// Popular values taken from the loaded data (courses.branch_group and
// colleges.city_normalized, ordered by row count) so filtered requests match
// real rows rather than returning empty sets.
export const BRANCHES = [
  'Computer Engineering',
  'Computer Science and Engineering',
  'Information Technology',
  'Artificial Intelligence and Data Science',
  'Electronics and Telecommunication Engineering',
  'Mechanical Engineering',
  'Civil Engineering',
  'Electrical Engineering',
];
export const CITIES = ['pune', 'mumbai', 'nagpur', 'nashik', 'solapur', 'kolhapur', 'ahmednagar'];
export const COLLEGE_SEARCHES = ['pune', 'government', 'vishwakarma', 'institute of technology', 'sinhgad'];

// A spread of real college codes that have 2026 cutoff rows locally.
export const COLLEGE_CODES = [
  '01002', '01012', '01105', '01119', '02008', '02032', '02111', '02127',
  '02250', '02508', '03012', '03035', '03139', '03182', '03199', '03215',
  '03351', '03439', '03470', '04004', '04104', '04133', '04145', '04190',
  '05003', '05104', '05124', '05168', '05239', '05380', '05411', '06004',
  '06122', '06144', '06175', '06203', '06250', '06271', '06283', '06308',
];

// Rough share of real applicants per category (OPEN dominates); weights only.
const CATEGORY_WEIGHTS = [
  ['OPEN', 40], ['OBC', 18], ['SEBC', 8], ['SC', 7], ['EWS', 7], ['TFWS', 4],
  ['NT1', 2], ['NT2', 2], ['NT3', 2], ['VJ', 2], ['ST', 3], ['PWD_OPEN', 1],
  ['DEF_OPEN', 1], ['MI', 1], ['ORPHAN', 1], ['DEF_OBC', 1],
];

function weighted(rnd, pairs) {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rnd() * total;
  for (const [v, w] of pairs) {
    if ((r -= w) < 0) return v;
  }
  return pairs[pairs.length - 1][0];
}
const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length)];
function pickSome(rnd, arr, max) {
  const n = 1 + Math.floor(rnd() * max);
  const copy = arr.slice();
  const out = [];
  while (out.length < n && copy.length) out.push(copy.splice(Math.floor(rnd() * copy.length), 1)[0]);
  return out;
}

function qs(params) {
  const parts = [];
  for (const [k, v] of params) parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

/** GET /api/v1/cutoffs: ~20% unfiltered, the rest a realistic filter mix. */
export function cutoffsPath(rnd) {
  if (rnd() < 0.2) return { name: 'cutoffs_unfiltered', path: '/api/v1/cutoffs' };
  const p = [];
  if (rnd() < 0.1) p.push(['year', '2025']);
  if (rnd() < 0.4) p.push(['round', String(1 + Math.floor(rnd() * 4))]);
  if (rnd() < 0.9) p.push(['category', weighted(rnd, CATEGORY_WEIGHTS)]);
  if (rnd() < 0.3) p.push(['gender', rnd() < 0.5 ? 'male' : 'female']);
  if (rnd() < 0.5) for (const b of pickSome(rnd, BRANCHES, 2)) p.push(['branch', b]);
  if (rnd() < 0.35) for (const c of pickSome(rnd, CITIES, 2)) p.push(['city', c]);
  if (rnd() < 0.05) p.push(['college_name', pick(rnd, COLLEGE_SEARCHES)]);
  return { name: 'cutoffs_filtered', path: `/api/v1/cutoffs${qs(p)}` };
}

export function metaPath(rnd) {
  const p = [];
  if (rnd() < 0.25) for (const c of pickSome(rnd, CITIES, 2)) p.push(['city', c]);
  return { name: 'cutoffs_meta', path: `/api/v1/cutoffs/meta${qs(p)}` };
}

// There is no /api/v1/colleges route in the backend; the per-college page
// data comes from /api/v1/cutoffs/college/:code, so that stands in for it.
export function collegePath(rnd) {
  return { name: 'college_page', path: `/api/v1/cutoffs/college/${pick(rnd, COLLEGE_CODES)}` };
}

export function faqsPath() {
  return { name: 'faqs', path: '/api/v1/faqs' };
}

/** One read request, mixed: 55% cutoffs list, 15% meta, 15% college page, 15% FAQs. */
export function readRequest(rnd) {
  const r = rnd();
  if (r < 0.55) return cutoffsPath(rnd);
  if (r < 0.7) return metaPath(rnd);
  if (r < 0.85) return collegePath(rnd);
  return faqsPath();
}

/**
 * POST /api/v1/predict body. Percentiles carry 7 decimals like real MHT-CET
 * scores, so (as in production) almost every request is a predictor cache miss.
 */
export function predictBody(rnd) {
  const body = {
    category: weighted(rnd, CATEGORY_WEIGHTS),
    gender: rnd() < 0.6 ? 'Male' : 'Female',
  };
  if (rnd() < 0.85) {
    // Skewed toward the 60-99.9 band where most predictor users sit.
    const pct = 100 - Math.pow(rnd(), 1.7) * 45;
    body.percentile = Math.min(99.9999999, Number(pct.toFixed(7)));
  } else {
    body.rank = 1 + Math.floor(Math.pow(rnd(), 1.5) * 120000);
  }
  if (rnd() < 0.6) body.preferred_branches = pickSome(rnd, BRANCHES, 3);
  if (rnd() < 0.4) body.cities = pickSome(rnd, CITIES, 2);
  if (rnd() < 0.1) body.include_tfws = true;
  return body;
}

/** mulberry32: small seeded PRNG for repeatable Node-side sampling. */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
