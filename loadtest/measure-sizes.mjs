#!/usr/bin/env node
// Response-size and gzip measurement. Replays a seeded sample of the SAME
// request mix the k6 scripts use (lib/mix.js), one request at a time, saves
// every response body under results/samples/ (git-ignored), and measures:
//   - header bytes (status line + headers, as sent; the backend has no
//     compression middleware, so these are uncompressed responses)
//   - body bytes as served
//   - body bytes after gzip (zlib level 6, the usual nginx/CDN default) of
//     the saved body
// Run it while nothing else loads the backend (it is not a load test):
//   node loadtest/measure-sizes.mjs [samplesPerKind=300]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { readRequest, predictBody, seeded } from './lib/mix.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || 'http://localhost:5055';
const N = Number(process.argv[2] || 300);
const PER_USER = 15;
const SAMPLES = path.join(HERE, 'results', 'samples');

let ipCounter = 0;
// Fresh client IP per request so the per-IP limiters never trip (the perf
// container trusts X-Forwarded-For; see docker-compose.perf.yml).
const nextIp = () => { ipCounter++; return `10.200.${(ipCounter >> 8) & 255}.${ipCounter & 255}`; };

function headerBytes(res) {
  let n = `HTTP/1.1 ${res.status} ${res.statusText}\r\n`.length + 2;
  for (const [k, v] of res.headers) n += k.length + 2 + Buffer.byteLength(v) + 2;
  return n;
}

async function sample(kind, makeRequest, rnd) {
  const dir = path.join(SAMPLES, kind);
  fs.mkdirSync(dir, { recursive: true });
  const rows = [];
  for (let i = 0; i < N; i++) {
    const { name, url, init } = makeRequest(rnd);
    const res = await fetch(url, init);
    const body = Buffer.from(await res.arrayBuffer());
    if (res.status !== 200) throw new Error(`${kind} ${name} -> HTTP ${res.status}: ${body.toString().slice(0, 200)}`);
    const file = path.join(dir, `${String(i).padStart(4, '0')}-${name}.json`);
    fs.writeFileSync(file, body);
    const gz = zlib.gzipSync(fs.readFileSync(file), { level: 6 });
    rows.push({ name, header: headerBytes(res), body: body.length, gzipBody: gz.length });
  }
  return rows;
}

const mean = (rows, f) => rows.reduce((s, r) => s + f(r), 0) / rows.length;
function summarize(rows) {
  const header = mean(rows, (r) => r.header);
  const body = mean(rows, (r) => r.body);
  const gzipBody = mean(rows, (r) => r.gzipBody);
  const byName = {};
  for (const r of rows) (byName[r.name] ||= []).push(r);
  return {
    samples: rows.length,
    perRequest: { header, body, total: header + body, gzipTotal: header + gzipBody, gzipRatio: gzipBody / body },
    byEndpoint: Object.fromEntries(Object.entries(byName).map(([k, rs]) => [k, {
      share: rs.length / rows.length,
      body: mean(rs, (r) => r.body),
      gzipBody: mean(rs, (r) => r.gzipBody),
      maxBody: Math.max(...rs.map((r) => r.body)),
    }])),
  };
}

const reads = await sample('reads', (rnd) => {
  const r = readRequest(rnd);
  return { name: r.name, url: `${BASE}${r.path}`, init: { headers: { 'X-Forwarded-For': nextIp() } } };
}, seeded(20261129));

const predicts = await sample('predict', (rnd) => ({
  name: 'predict',
  url: `${BASE}/api/v1/predict`,
  init: {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': nextIp() },
    body: JSON.stringify(predictBody(rnd)),
  },
}), seeded(42));

const result = { measuredAt: new Date().toISOString(), samplesPerKind: N, reads: summarize(reads), predict: summarize(predicts) };
const mixedPerReq = (k) => 0.7 * result.reads.perRequest[k] + 0.3 * result.predict.perRequest[k];
result.mixed = { perRequest: { total: mixedPerReq('total'), gzipTotal: mixedPerReq('gzipTotal') } };

const KB = (b) => (b / 1024).toFixed(1);
const MB = (b) => (b / 1024 / 1024).toFixed(1);
const GB = (b) => (b / 1024 / 1024 / 1024).toFixed(2);
console.log('| traffic | per request (raw) | per request (gzip) | per user, 15 req (raw) | per user (gzip) | per 1,000 users (raw) | per 1,000 users (gzip) |');
console.log('|---|---|---|---|---|---|---|');
for (const [label, s] of [['reads', result.reads], ['predict', result.predict], ['mixed 70/30', result.mixed]]) {
  const raw = s.perRequest.total;
  const gz = s.perRequest.gzipTotal;
  console.log(`| ${label} | ${KB(raw)} KB | ${KB(gz)} KB | ${MB(raw * PER_USER)} MB | ${MB(gz * PER_USER)} MB | ${GB(raw * PER_USER * 1000)} GB | ${GB(gz * PER_USER * 1000)} GB |`);
}
for (const [kind, s] of [['reads', result.reads], ['predict', result.predict]]) {
  console.log(`\n${kind}: gzip ratio ${(s.perRequest.gzipRatio * 100).toFixed(1)}% of body, headers ${s.perRequest.header.toFixed(0)} B/response`);
  for (const [k, e] of Object.entries(s.byEndpoint)) {
    console.log(`  ${k}: share ${(e.share * 100).toFixed(0)}%, body ${KB(e.body)} KB -> gzip ${KB(e.gzipBody)} KB, max ${KB(e.maxBody)} KB`);
  }
}
// SIZES_OUT picks the output file, so a later run doesn't overwrite the baseline.
fs.writeFileSync(path.join(HERE, 'results', process.env.SIZES_OUT || 'sizes.json'), JSON.stringify(result, null, 2));
