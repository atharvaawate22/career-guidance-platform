#!/usr/bin/env node
// Per-level breakdown of a k6 run, from its gzipped CSV output plus the
// resource-monitor CSV. Usage (from loadtest/):
//   node analyze.mjs results/raw/reads.csv.gz [results/raw/reads-monitor.csv]
// Level timing must match the run: LEVELS / HOLD / RAMP env, same defaults
// as lib/k6common.js. Prints a markdown table and writes <name>-levels.json.
import fs from 'node:fs';
import zlib from 'node:zlib';
import readline from 'node:readline';

const [csvPath, monitorPath] = process.argv.slice(2);
if (!csvPath) {
  console.error('usage: node analyze.mjs <k6.csv.gz> [monitor.csv]');
  process.exit(1);
}
const LEVELS = (process.env.LEVELS || '5,10,15,20,30,40,60,80,100,120').split(',').map(Number);
const HOLD = Number(process.env.HOLD || 40);
const RAMP = Number(process.env.RAMP || 5);
const P95_LIMIT = 1500;
const ERR_LIMIT = 0.01;

// Hold window of each level, in seconds from test start.
const windows = LEVELS.map((level, i) => {
  const start = i * (RAMP + HOLD) + RAMP;
  return { level, start, end: start + HOLD };
});
const levelOf = (t) => windows.findIndex((w) => t >= w.start && t < w.end);

const blank = () => ({
  durations: [], byKind: {}, failed: 0, reqs: 0, status: {}, timeouts: 0,
  dataReceived: 0, dropped: 0, cacheHits: 0, cacheTotal: 0, cpu: [], mem: [], pgActive: [],
});
const lv = windows.map(blank);
const total = blank();

const input = fs.createReadStream(csvPath).pipe(csvPath.endsWith('.gz') ? zlib.createGunzip() : new (await import('node:stream')).PassThrough());
const rl = readline.createInterface({ input, crlfDelay: Infinity });
let header = null;
let t0 = null;
for await (const line of rl) {
  if (!header) { header = line.split(','); continue; }
  const c = line.split(',');
  const row = Object.fromEntries(header.map((h, i) => [h, c[i]]));
  let ts = Number(row.timestamp);
  if (ts > 1e12) ts /= 1000; // unix_milli
  if (t0 === null) t0 = ts;
  const idx = levelOf(ts - t0);
  const targets = idx >= 0 ? [lv[idx], total] : [total];
  const v = Number(row.metric_value);
  for (const b of targets) {
    switch (row.metric_name) {
      case 'http_req_duration': {
        b.durations.push(v);
        const k = (row.extra_tags || '').match(/kind=(\w+)/)?.[1] || 'other';
        (b.byKind[k] ||= []).push(v);
        b.reqs++;
        b.status[row.status] = (b.status[row.status] || 0) + 1;
        if (row.error_code === '1050') b.timeouts++;
        break;
      }
      case 'http_req_failed': b.failed += v; break;
      case 'data_received': b.dataReceived += v; break;
      case 'dropped_iterations': b.dropped += v; break;
      case 'x_cache_hit': b.cacheTotal++; b.cacheHits += v; break;
      default: break;
    }
  }
}

if (monitorPath && fs.existsSync(monitorPath)) {
  for (const line of fs.readFileSync(monitorPath, 'utf8').trim().split('\n').slice(1)) {
    const [ms, cpu, mem, pgActive] = line.split(',');
    const idx = levelOf(Number(ms) / 1000 - t0);
    if (idx < 0) continue;
    lv[idx].cpu.push(parseFloat(cpu));
    lv[idx].mem.push(parseFloat(mem));
    lv[idx].pgActive.push(Number(pgActive));
  }
}

const pct = (arr, p) => {
  if (!arr.length) return NaN;
  const s = Float64Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const max = (a) => (a.length ? Math.max(...a) : NaN);
const f0 = (n) => (Number.isFinite(n) ? n.toFixed(0) : '-');
const f1 = (n) => (Number.isFinite(n) ? n.toFixed(1) : '-');

const rows = lv.map((b, i) => {
  const errRate = b.reqs ? b.failed / b.reqs : NaN;
  const p95 = pct(b.durations, 95);
  return {
    level: windows[i].level,
    achievedRps: b.reqs / HOLD,
    reqs: b.reqs,
    p50: pct(b.durations, 50), p95, p99: pct(b.durations, 99),
    p95ByKind: Object.fromEntries(Object.entries(b.byKind).map(([k, d]) => [k, pct(d, 95)])),
    errRate,
    status: b.status,
    timeouts: b.timeouts,
    dropped: b.dropped,
    cacheHitRate: b.cacheTotal ? b.cacheHits / b.cacheTotal : NaN,
    bytesPerReq: b.reqs ? b.dataReceived / b.reqs : NaN,
    cpuAvg: avg(b.cpu), cpuMax: max(b.cpu), memMaxMiB: max(b.mem), pgActiveMax: max(b.pgActive),
    pass: b.reqs > 0 && p95 < P95_LIMIT && errRate < ERR_LIMIT && b.dropped === 0,
  };
});

const ok = rows.filter((r) => r.pass).map((r) => r.level);
// "Highest passing rate" only counts an unbroken run of passing levels from
// the bottom, so a lucky level after a failure is not reported as capacity.
let sustained = null;
for (const r of rows) { if (r.pass) sustained = r.level; else break; }

console.log(`\n${csvPath}`);
console.log('| target req/s | achieved req/s | p50 ms | p95 ms | p99 ms | errors | 429 | timeouts | dropped iters | cache hit | CPU avg/max (% of 1 core) | mem max MiB | pg active max | pass |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  console.log(`| ${r.level} | ${f1(r.achievedRps)} | ${f0(r.p50)} | ${f0(r.p95)} | ${f0(r.p99)} | ${f1(r.errRate * 100)}% | ${r.status['429'] || 0} | ${r.timeouts} | ${f0(r.dropped)} | ${Number.isFinite(r.cacheHitRate) ? f0(r.cacheHitRate * 100) + '%' : '-'} | ${f1(r.cpuAvg)} / ${f1(r.cpuMax)} | ${f0(r.memMaxMiB)} | ${f0(r.pgActiveMax)} | ${r.pass ? 'yes' : 'no'} |`);
}
const allP = (k) => f0(pct(total.durations, k));
console.log(`\nWhole run: ${total.reqs} requests, p50=${allP(50)} p95=${allP(95)} p99=${allP(99)} ms, ` +
  `errors=${f1((total.failed / total.reqs) * 100)}%, dropped=${f0(total.dropped)}, ` +
  `data_received=${total.dataReceived} B (${f0(total.dataReceived / total.reqs)} B/request), statuses=${JSON.stringify(total.status)}`);
for (const [k, d] of Object.entries(total.byKind)) {
  console.log(`  ${k}: ${d.length} requests, p50=${f0(pct(d, 50))} p95=${f0(pct(d, 95))} p99=${f0(pct(d, 99))} ms`);
}
console.log(`Highest sustained level within thresholds: ${sustained ?? 'none'} req/s (all passing levels: ${ok.join(', ') || 'none'})`);

const out = csvPath.replace(/\.csv(\.gz)?$/, '-levels.json');
fs.writeFileSync(out, JSON.stringify({ levels: rows, sustained, total: {
  reqs: total.reqs, dataReceived: total.dataReceived, failed: total.failed, dropped: total.dropped,
  status: total.status, p50: pct(total.durations, 50), p95: pct(total.durations, 95), p99: pct(total.durations, 99),
} }, null, 2));
