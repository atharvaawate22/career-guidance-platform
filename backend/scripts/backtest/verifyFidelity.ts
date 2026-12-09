/**
 * Proves the LIVE predictor does what was backtested: runs the real
 * PredictorService (real SQL, read-only) and diffs every option and tier with
 * the F5 rule applied in memory to the snapshot.
 *
 * Run from backend/ (after snapshot.ts):
 *   npx ts-node --transpile-only scripts/backtest/verifyFidelity.ts
 *
 * Differences from the backtest's F5 that are deliberate in production:
 * no "at least 5 Safe" fallback, and the SAFE_TIER_LIMIT / PER_TIER_LIMIT row caps.
 *
 * (Before F5 shipped, this script checked lib/predictorCopy.js, the copy of the
 * old sqrt-window predictor, against the old query: 56/56 requests identical.)
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pool from '../../src/config/database';
import { ACTIVE_CUTOFF_YEAR, PER_TIER_LIMIT, SAFE_TIER_LIMIT } from '../../src/config/constants';
import { PredictorService, TIER_MARGINS } from '../../src/modules/predictor/predictor.service';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const copy = require('./lib/predictorCopy');

type Row = Record<string, any>;
/** 6000 * 1.35 is 8100.000000000001 in floating point. */
const EPS = 1e-6;

async function main(): Promise<void> {
  const snap = JSON.parse(
    fs.readFileSync(path.join(__dirname, '.data', 'cutoffs-snapshot.json'), 'utf-8'),
  );
  const service = new PredictorService();
  const profiles: Row[] = [
    { category: 'OPEN', gender: 'Male' },
    { category: 'OPEN', gender: 'Female' },
    { category: 'OBC', gender: 'Male' },
    { category: 'SC', gender: 'Female' },
    { category: 'EWS', gender: 'Male' },
    { category: 'OPEN', gender: 'Male', includeTfws: true },
    { category: 'DEF_OPEN', gender: 'Male' },
    { category: 'OPEN', gender: 'Male', cities: ['pune'] },
  ];
  const ranks = [250, 1800, 6000, 21000, 47000, 90000, 160000, 210000];

  let bad = 0;
  let checked = 0;
  for (const p of profiles) {
    const opts = new Map<string, number[]>(); // key -> [r1, r3, r4]
    for (const r of snap.rows as Row[]) {
      if (r.y !== ACTIVE_CUTOFF_YEAR || !copy.profileMatches(r, p)) continue;
      const k = copy.optionKey(r);
      const o = opts.get(k) ?? [0, 0, 0];
      if (r.r === 1) o[0] = Math.max(o[0], r.cr);
      if (r.r <= 3) o[1] = Math.max(o[1], r.cr);
      o[2] = Math.max(o[2], r.cr);
      opts.set(k, o);
    }
    for (const rank of ranks) {
      const want: Record<string, Map<string, number>> = { safe: new Map(), target: new Map(), dream: new Map() };
      for (const [k, [r1, r3, r4]] of opts) {
        if (!r1) continue;
        if (r1 >= rank * TIER_MARGINS.safe - EPS) want.safe.set(k, r1);
        else if (r3 >= rank * TIER_MARGINS.target - EPS) want.target.set(k, r1);
        else if (r4 >= rank * TIER_MARGINS.dream - EPS) want.dream.set(k, r1);
      }
      const t0 = process.hrtime.bigint();
      const json = await service.predictCollegesJson({
        rank, category: p.category, gender: p.gender, include_tfws: !!p.includeTfws, cities: p.cities,
      });
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      const got = JSON.parse(json);
      const problems: string[] = [];
      for (const tier of ['safe', 'target', 'dream'] as const) {
        const keys = got[tier].map((o: Row) => `${o.college_name}\u0001${o.branch}\u0001${o.category}`);
        if (new Set(keys).size !== keys.length) problems.push(`${tier}: duplicate options`);
        const expected = Math.min(want[tier].size, tier === 'safe' ? SAFE_TIER_LIMIT : PER_TIER_LIMIT);
        if (keys.length !== expected) problems.push(`${tier}: ${keys.length} rows, expected ${expected}`);
        got[tier].forEach((o: Row, i: number) => {
          if (want[tier].get(keys[i]) !== o.cutoff_rank) problems.push(`${tier}: ${keys[i]} cutoff ${o.cutoff_rank}`);
        });
      }
      checked += 1;
      if (problems.length) bad += 1;
      console.log(
        `${problems.length ? 'DIFF' : 'OK  '} ${JSON.stringify(p)} rank=${rank}: ${got.safe.length}/${got.target.length}/${got.dream.length}, ` +
          `${Math.round(json.length / 1024)} KB, ${Math.round(ms)} ms ${problems.slice(0, 3).join(' ; ')}`,
      );
    }
  }
  console.log(`\n${checked - bad}/${checked} requests match the backtested rule.`);
  if (bad) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
