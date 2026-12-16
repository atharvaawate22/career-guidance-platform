/**
 * Loads the cleaned 2019-2026 cutoffs from the sibling cap-cutoff-analysis
 * project (data/clean/*.csv, built from the official CET Cell PDFs and
 * verified there) and maps them to the backtest snapshot row format:
 *   { y, r, cc, cn, b, bg, city, cat, sq, g, pool, st, cr, cp }
 * using the same category semantics as CETHub's loaders
 * (category + subquota + gender, see utils/cutoffFilters.ts).
 *
 * Read-only. Location: CAP_ANALYSIS_DIR, or ../cap-cutoff-analysis next to
 * this repo.
 *
 * Coverage: Maharashtra State, HU/OHU and Minority seat sections (1-6). The
 * All India section (7) is not parsed there; none of the simulated profiles
 * use it.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const DEFAULT_DIR = path.resolve(__dirname, '..', '..', '..', '..', '..', 'cap-cutoff-analysis');

/** Minimal RFC-4180 CSV parser (quoted fields, doubled quotes). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

const POOL_BY_SECTION = { 1: 'STATE', 2: 'HU_HU', 3: 'HU_OHU', 4: 'OHU_OHU', 5: 'OHU_HU', 6: 'MINORITY' };

/** dim_category row -> CETHub (category, subquota, gender). */
function mapCategory(c) {
  switch (c.quota) {
    case 'Regular': return { cat: c.base_category, sq: null, g: c.gender || null };
    case 'EWS': return { cat: null, sq: 'EWS', g: null };
    case 'TFWS': return { cat: null, sq: 'TFWS', g: null };
    case 'Minority': return { cat: null, sq: 'MINORITY', g: null };
    case 'Orphan': return { cat: null, sq: 'ORPHAN', g: null };
    case 'DEF': case 'DEF-Common': return { cat: c.base_category, sq: 'DEF', g: null };
    case 'PWD': case 'PWD-Common': return { cat: c.base_category, sq: 'PWD', g: null };
    default: return null;
  }
}

function loadCapAnalysis(dir = process.env.CAP_ANALYSIS_DIR || DEFAULT_DIR) {
  const clean = path.join(dir, 'data', 'clean');
  if (!fs.existsSync(path.join(clean, 'fact_cutoff.csv.gz'))) {
    throw new Error(`cap-cutoff-analysis data not found in ${clean}. Set CAP_ANALYSIS_DIR.`);
  }
  const read = (f) => parseCsv(fs.readFileSync(path.join(clean, f), 'utf-8'));
  const colleges = new Map(read('dim_college.csv').map((c) => [c.college_code, c]));
  const branches = new Map(read('dim_branch.csv').map((b) => [b.branch_id, b]));
  const courses = new Map(read('dim_course.csv').map((c) => [c.course_id, c]));
  const cats = new Map(read('dim_category.csv').map((c) => [c.category_code, mapCategory(c)]));
  const years = read('dim_year.csv');
  const meritSize = Object.fromEntries(years.map((y) => [Number(y.year), Number(y.max_merit_no)]));

  const fact = parseCsv(zlib.gunzipSync(fs.readFileSync(path.join(clean, 'fact_cutoff.csv.gz'))).toString('utf-8'));
  const rows = [];
  let skipped = 0;
  for (const f of fact) {
    const pool = POOL_BY_SECTION[f.section_id];
    const cat = cats.get(f.category_code);
    const course = courses.get(f.course_id);
    const cr = Number(f.closing_rank);
    if (!pool || !cat || !course || !(cr > 0)) { skipped++; continue; }
    const branch = branches.get(course.branch_id);
    const college = colleges.get(course.college_code);
    rows.push({
      y: Number(f.year),
      r: Number(f.round_no),
      cc: course.college_code,
      cn: college ? college.college_name : course.college_code,
      b: branch ? branch.branch_name : `branch ${course.branch_id}`,
      bg: branch ? branch.branch_group : null,
      city: null,
      cat: cat.cat,
      sq: cat.sq,
      g: cat.g,
      pool,
      st: f.stage,
      cr,
      cp: f.closing_percentile === '' ? null : Number(f.closing_percentile),
    });
  }
  return { takenAt: `cap-cutoff-analysis ${dir}`, rows, meritSize, skipped };
}

module.exports = { loadCapAnalysis };
