// Summarizes a V8 .cpuprofile (from node --cpu-prof): where self time went,
// grouped by function and by coarse category, so the dominant cost is
// readable without opening DevTools.
//   node loadtest/summarize-profile.mjs <file.cpuprofile> [out.md]
import fs from 'node:fs';

const [file, out] = process.argv.slice(2);
const prof = JSON.parse(fs.readFileSync(file, 'utf8'));

const byId = new Map(prof.nodes.map((n) => [n.id, n]));
const self = new Map(); // node id -> microseconds
const dts = prof.timeDeltas;
for (let i = 0; i < prof.samples.length; i++) {
  const id = prof.samples[i];
  self.set(id, (self.get(id) || 0) + (dts[i] || 0));
}
const total = [...self.values()].reduce((a, b) => a + b, 0);

function short(url) {
  if (!url) return '(native)';
  const m = url.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  if (m) return m[1];
  const d = url.match(/\/dist\/(.*)$/);
  if (d) return `app:${d[1]}`;
  return url.replace(/^node:/, 'node:').replace(/^file:\/\//, '');
}

function category(node) {
  const { functionName: fn, url } = node.callFrame;
  if (fn === '(idle)') return 'idle';
  if (fn === '(garbage collector)') return 'GC';
  if (fn === '(program)') return 'V8/program';
  // The profile covers the whole process, including boot. Group module
  // loading/compilation so it can be told apart from per-request work.
  if (
    url.startsWith('node:internal/modules') ||
    url.startsWith('node:internal/bootstrap') ||
    ['wrapSafe', 'compileFunctionForCJSLoader', 'internalModuleStat', 'internalModuleReadJSON',
      'readFileUtf8', 'dlopen', 'addRootCerts', 'realpathSync', 'ModuleWrap', 'lstat'].includes(fn)
  ) return 'startup: module loading';
  if (/^(stringify|JSONStringify|JSON\.stringify)$/.test(fn) || fn === 'stringify') return 'JSON.stringify';
  if (fn === 'parse' && !url) return 'JSON.parse';
  if (url.includes('node_modules/pg')) return 'pg (driver + row parsing)';
  if (url.includes('node_modules/ioredis') || url.includes('node_modules/redis-parser')) return 'ioredis';
  if (url.includes('node_modules/pino')) return 'pino logging';
  if (url.includes('node_modules/express') || url.includes('node_modules/router') || url.includes('node_modules/body-parser')) return 'express';
  if (url.includes('node_modules/etag') || fn === 'createHash' || fn === 'update' && url.includes('crypto')) return 'etag/hash';
  if (url.includes('node_modules/helmet')) return 'helmet';
  if (url.includes('node_modules/zod')) return 'zod';
  if (url.includes('node_modules/@sentry')) return 'sentry';
  if (url.includes('/dist/')) return 'app code';
  if (url.startsWith('node:')) return 'node core';
  if (!url) return `native: ${fn || '(anonymous)'}`;
  return 'other deps';
}

const byFn = new Map();
const byCat = new Map();
for (const [id, us] of self) {
  const n = byId.get(id);
  const cf = n.callFrame;
  const key = `${cf.functionName || '(anonymous)'}  [${short(cf.url)}${cf.url ? `:${cf.lineNumber + 1}` : ''}]`;
  byFn.set(key, (byFn.get(key) || 0) + us);
  const c = category(n);
  byCat.set(c, (byCat.get(c) || 0) + us);
}

const busy = total - (byCat.get('idle') || 0);
const pct = (us, base) => ((100 * us) / base).toFixed(1);
const lines = [];
lines.push(`Profile: ${file}`);
lines.push(`Sampled ${(total / 1e6).toFixed(1)} s, busy (non-idle) ${(busy / 1e6).toFixed(1)} s`);
lines.push('');
lines.push('| Category | Self time (s) | % of busy |');
lines.push('|---|---:|---:|');
for (const [c, us] of [...byCat].sort((a, b) => b[1] - a[1])) {
  if (c === 'idle') continue;
  lines.push(`| ${c} | ${(us / 1e6).toFixed(2)} | ${pct(us, busy)}% |`);
}
lines.push('');
lines.push('| Top functions by self time | Self time (s) | % of busy |');
lines.push('|---|---:|---:|');
for (const [k, us] of [...byFn].sort((a, b) => b[1] - a[1]).slice(0, 25)) {
  if (k.startsWith('(idle)')) continue;
  lines.push(`| \`${k.replace(/\|/g, '\\|')}\` | ${(us / 1e6).toFixed(2)} | ${pct(us, busy)}% |`);
}
const text = lines.join('\n');
console.log(text);
if (out) fs.writeFileSync(out, text + '\n');
