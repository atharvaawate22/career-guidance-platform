# Predictor formula backtest

Offline tooling to compare college-predictor tiering formulas against what
really happened. It never writes to the database.

Run from `backend/`:

```bash
# 1. Read-only snapshot of all cutoff rows (one SELECT), saved to .data/ (gitignored)
npx ts-node --transpile-only scripts/backtest/snapshot.ts

# 2. Check the live predictor still does exactly what was backtested (F5)
npx ts-node --transpile-only scripts/backtest/verifyFidelity.ts

# 3. Tune and score every formula (about 1 minute)
node scripts/backtest/run.js
```

Step 3 writes `docs/predictor-backtest/RESULTS.md` (all numbers) and
`results.json`. The conclusions are in `docs/predictor-backtest/README.md`.

| File | What it does |
|---|---|
| `lib/predictorCopy.js` | In-memory copy of the production filters, and of the old sqrt-window predictor (the F0 baseline) |
| `verifyFidelity.ts` | Runs the real `PredictorService` and diffs every option with the F5 rule |
| `lib/data.js` | Builds simulated students (13 profiles × 40 ranks) and each option's train-year cutoffs and test-year outcomes |
| `lib/formulas.js` | Candidate formulas F0b–F4 and their parameter grids |
| `lib/evaluate.js` | Scoring against your tier promises, rank bands, goals and the score |
| `run.js` | Tuning with a two-half college split, report writer |
| `multiyear.js` | Out-of-year test on 2019-2026 (needs the sibling `cap-cutoff-analysis` project) |
| `tune-f5.js` | Re-tunes the production margins: run after loading a new year, then update `TIER_MARGINS` |
| `check-f5-inputs.js`, `check-f5-tail.js` | Percentile input, the Safe fallback, and the lowest ranks |
| `check-percentile-growth.js` | Which merit-list growth factor to apply to percentile input |

Re-run after loading new cutoff years. To test 2026→2027 later, change
`TRAIN_YEAR`/`TEST_YEAR` in `lib/data.js`.
