// CPU-profiling load for GET /api/v1/cutoffs only (see profile.sh).
// A constant arrival rate just under the baseline's reads ceiling, so the
// profile shows where CPU goes while the server is busy but not collapsing.
// Same request mix as reads.js's /cutoffs share (20% unfiltered, 80% filtered).
import http from 'k6/http';
import { check } from 'k6';
import { cutoffsPath } from './lib/mix.js';
import { BASE_URL, cacheHit } from './lib/k6common.js';
import exec from 'k6/execution';

export const options = {
  scenarios: {
    cutoffs: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE || 8),
      timeUnit: '1s',
      duration: __ENV.DURATION || '90s',
      preAllocatedVUs: 50,
      maxVUs: 400,
    },
  },
};

export default function () {
  const user = Math.floor(exec.scenario.iterationInTest / 15);
  const res = http.get(`${BASE_URL}${cutoffsPath(Math.random).path}`, {
    headers: { 'X-Forwarded-For': `10.${(user >> 16) & 255}.${(user >> 8) & 255}.${user & 255}` },
    timeout: '30s',
  });
  const xc = res.headers['X-Cache'];
  if (xc) cacheHit.add(xc === 'HIT');
  check(res, { 'status is 2xx': (r) => r.status >= 200 && r.status < 300 });
}
