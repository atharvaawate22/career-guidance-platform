import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { Counter, Rate } from 'k6/metrics';
import { readRequest, predictBody } from './mix.js';

export const BASE_URL = __ENV.BASE_URL || 'http://localhost:5055';

// One simulated user = this many consecutive requests from one client IP.
export const REQUESTS_PER_USER = 15;

// Stepped arrival rate 5 -> 120 req/s: a short ramp into each level, then a
// hold, so each level can be measured on its own (see analyze.mjs).
// Override with LEVELS="5,10,20" and HOLD/RAMP (seconds) for quick runs.
const LEVELS = (__ENV.LEVELS || '5,10,15,20,30,40,60,80,100,120').split(',').map(Number);
const HOLD = Number(__ENV.HOLD || 40);
const RAMP = Number(__ENV.RAMP || 5);

export function steppedStages() {
  const stages = [];
  for (const level of LEVELS) {
    stages.push({ target: level, duration: `${RAMP}s` });
    stages.push({ target: level, duration: `${HOLD}s` });
  }
  return stages;
}

export function scenario() {
  return {
    executor: 'ramping-arrival-rate',
    startRate: LEVELS[0],
    timeUnit: '1s',
    preAllocatedVUs: 50,
    // At 0.1 CPU latencies can reach tens of seconds, which needs many VUs to
    // hold the arrival rate. When even these are all busy, k6 counts
    // dropped_iterations: a saturation signal, reported in the results.
    maxVUs: Number(__ENV.MAX_VUS || 800),
    stages: steppedStages(),
  };
}

export const thresholds = {
  http_req_duration: ['p(95)<1500'],
  http_req_failed: ['rate<0.01'],
};

export const cacheHit = new Rate('x_cache_hit');
export const rateLimited = new Counter('rate_limited_429');

/**
 * Rate-limiter handling: each simulated user (REQUESTS_PER_USER consecutive
 * iterations in the test) gets its own client IP via X-Forwarded-For, which
 * the backend honours because the perf container sets TRUST_PROXY=true. So
 * the per-IP limits stay in force, but per user, as for distinct real
 * visitors, instead of every request in the test sharing k6's single IP.
 */
function clientIpForThisUser() {
  const user = Math.floor(exec.scenario.iterationInTest / REQUESTS_PER_USER);
  return `10.${(user >> 16) & 255}.${(user >> 8) & 255}.${user & 255}`;
}

const TIMEOUT = __ENV.HTTP_TIMEOUT || '30s';

function record(res) {
  if (res.status === 429) rateLimited.add(1);
  const xc = res.headers['X-Cache'];
  if (xc) cacheHit.add(xc === 'HIT');
  check(res, { 'status is 2xx': (r) => r.status >= 200 && r.status < 300 });
}

export function doRead() {
  const req = readRequest(Math.random);
  const res = http.get(`${BASE_URL}${req.path}`, {
    headers: { 'X-Forwarded-For': clientIpForThisUser() },
    tags: { name: req.name, kind: 'read' },
    timeout: TIMEOUT,
  });
  record(res);
}

export function doPredict() {
  const res = http.post(`${BASE_URL}/api/v1/predict`, JSON.stringify(predictBody(Math.random)), {
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': clientIpForThisUser() },
    tags: { name: 'predict', kind: 'predict' },
    timeout: TIMEOUT,
  });
  record(res);
}

/** Writes the end-of-test summary as JSON next to the raw CSV. */
export function summaryWriter(defaultLabel) {
  const label = __ENV.SUMMARY_LABEL || defaultLabel;
  return (data) => ({
    [`results/raw/${label}-summary.json`]: JSON.stringify(data, null, 2),
    stdout: `\n${label}: ${data.metrics.http_reqs.values.count} requests, ` +
      `p95=${data.metrics.http_req_duration.values['p(95)'].toFixed(0)}ms, ` +
      `failed=${(data.metrics.http_req_failed.values.rate * 100).toFixed(2)}%, ` +
      `data_received=${data.metrics.data_received.values.count} bytes\n`,
  });
}
