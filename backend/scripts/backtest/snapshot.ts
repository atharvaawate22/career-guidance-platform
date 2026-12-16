/**
 * Take a read-only snapshot of every cutoff row the predictor backtest needs,
 * so the formula experiments run offline and never load the production DB.
 *
 * Run from backend/:
 *   npx ts-node --transpile-only scripts/backtest/snapshot.ts
 *
 * Writes scripts/backtest/.data/cutoffs-snapshot.json (gitignored).
 * One SELECT, no writes.
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pool, { query } from '../../src/config/database';

async function main(): Promise<void> {
  const sql = `
    SELECT
      co.academic_year      AS y,
      co.cap_round          AS r,
      col.college_code      AS cc,
      col.name              AS cn,
      c.course_name         AS b,
      c.branch_group        AS bg,
      col.city_normalized   AS city,
      co.category           AS cat,
      co.subquota           AS sq,
      co.gender             AS g,
      co.allotment_pool     AS pool,
      co.stage              AS st,
      co.closing_rank       AS cr,
      co.closing_percentile AS cp
    FROM cutoffs co
    JOIN courses  c   ON c.id = co.course_id
    JOIN colleges col ON col.college_code = c.college_code
    WHERE co.closing_rank IS NOT NULL
  `;
  const res = await query(sql, [], { name: 'backtest.snapshot' });
  const rows = res.rows.map((x: Record<string, unknown>) => ({
    ...x,
    cp: x.cp === null ? null : Number(x.cp),
  }));

  const outDir = path.join(__dirname, '.data');
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, 'cutoffs-snapshot.json');
  fs.writeFileSync(
    out,
    JSON.stringify({ takenAt: new Date().toISOString(), rows }),
  );

  const byYearRound = new Map<string, number>();
  for (const r of rows) {
    const k = `${r.y} R${r.r}`;
    byYearRound.set(k, (byYearRound.get(k) ?? 0) + 1);
  }
  console.log(`Wrote ${rows.length} rows to ${out}`);
  for (const [k, n] of [...byYearRound].sort()) console.log(`  ${k}: ${n}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
