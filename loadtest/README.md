# CET Hub backend load tests

k6 scripts that measure how much traffic the backend takes on Render-free-like
resources: **0.1 CPU, 512 MB, `DB_POOL_MAX=5`**. Everything runs locally in
Docker. Nothing here touches production, and no app code is changed.

Results of the first run: [`results/baseline.md`](results/baseline.md).

## What is in here

| File | Purpose |
|---|---|
| `reads.js` | GET `/cutoffs` (~20% unfiltered, ~80% filtered), `/cutoffs/meta`, `/cutoffs/college/:code`, `/faqs` |
| `predict.js` | POST `/predict` with random percentiles (7 decimals), ranks, categories, branches, cities |
| `mixed.js` | 70% reads / 30% predict in one scenario |
| `lib/mix.js` | The request mix, shared by k6 and `measure-sizes.mjs` |
| `lib/k6common.js` | Arrival-rate stages, thresholds, per-user client IPs, summary output |
| `docker-compose.perf.yml` | Overlay on the root `docker-compose.yml`: TLS Postgres, limited backend, k6 runner |
| `run.sh` | One clean run: flush Redis, restart backend, monitor, k6, log summary, analysis |
| `monitor.sh` | Samples backend CPU/memory and active Postgres queries every ~2 s |
| `analyze.mjs` | Per-level table from the k6 CSV: achieved rate, p50/p95/p99, errors, 429s, timeouts, CPU |
| `measure-sizes.mjs` | Saves sample responses, measures bytes per request raw and gzipped |

There is no `/api/v1/colleges` route. The per-college data is
`/api/v1/cutoffs/college/:code`, so the reads mix uses that instead.

**Load shape:** all three scripts use the `ramping-arrival-rate` executor and step
through 5, 10, 15, 20, 30, 40, 60, 80, 100 and 120 req/s. Each step is a 5 s
ramp followed by a 40 s hold, about 7.5 minutes per script.

**Thresholds:** `p(95) < 1500 ms` and `http_req_failed < 1%`. `analyze.mjs`
checks them per level, and a level only passes if no iterations were dropped.

**Rate limiters:** the limits are not raised. The perf container sets the
existing `TRUST_PROXY=true` env var. Each simulated user (15 consecutive
requests) then sends its own `X-Forwarded-For` client IP, so every user gets
their own limiter bucket, as distinct real visitors would. Without this, every
request in the test shares k6's single IP, and the 30/min predict limit alone
would cap the test at 0.5 req/s. Any 429s are still counted.

## One-time setup

Run these from the repo root, in Git Bash. Host port 5432 is often taken by a
locally installed Postgres, so the container is published on 55432.

```bash
export MSYS_NO_PATHCONV=1 POSTGRES_PORT=55432
C="docker compose -p cethub-perf -f docker-compose.yml -f loadtest/docker-compose.perf.yml --profile perf"

# 1. Postgres (TLS on) + Redis, in their own cethub-perf volumes
$C up -d postgres redis

# 2. Base schema, then start the backend once so it applies the migrations
docker exec -i cethub-postgres psql -q -U postgres -d career_guidance < backend/src/config/schema.sql
$C up -d --build backend-perf
curl -s localhost:5055/api/v1/ready        # wait for {"ready":true}
```

```bash
# 3. Real cutoff data from the parsed CAP PDFs (scripts/parsed/), loaded with the
#    repo's own loaders. DATABASE_URL and REDIS_URL MUST be set explicitly:
#    the loaders also read backend/.env, which points at PRODUCTION.
#    dotenv never overrides variables that are already set.
cd backend
export DATABASE_URL=postgresql://postgres:postgres@localhost:55432/career_guidance
export REDIS_URL=redis://localhost:6379
CONFIRM_TRUNCATE=yes node scripts/load_cutoffs.js                      # 2025, rounds 1-4
for r in 1 2 3 4; do node scripts/load_cutoffs_incremental.js --dir ../scripts/parsed/round${r}_2026 --year 2026; done
for r in 1 2 3 4; do node scripts/load_ai_cutoffs_additive.js ../scripts/parsed/round${r}_2026_ai 2026; done
cd ..
docker exec cethub-postgres psql -U postgres -d career_guidance -c "select academic_year, count(*) from cutoffs group by 1"
# expect 2025 = 92,050 and 2026 = 103,085
```

## Running

From the repo root:

```bash
bash loadtest/run.sh reads
bash loadtest/run.sh predict
bash loadtest/run.sh mixed
```

Then, with nothing else hitting the backend:

```bash
node loadtest/measure-sizes.mjs 300     # response sizes, raw and gzip
```

For a quick check, use shorter levels. Pass the same values to `analyze.mjs`:

```bash
LEVELS=5,10 HOLD=10 RAMP=2 bash loadtest/run.sh mixed
```

**Outputs** go to `results/raw/`:

| File | Content | In git |
|---|---|---|
| `<name>-summary.json` | k6 end-of-test summary | yes |
| `<name>-levels.json` | Per-level analysis | yes |
| `<name>-backendlog.txt` | Pool timeouts, slow queries, 5xx, OOM | yes |
| `<name>.csv.gz` | Raw k6 samples | no (size) |
| `<name>-monitor.csv` | Resource samples | no (size) |
| `<name>-backend.log.gz` | Full backend log | no (size) |

### Options and extra tools

- `LABEL=<name> ./loadtest/run.sh reads` writes results under `<name>` instead
  of the script name (e.g. `after-reads`), so a re-run doesn't overwrite the baseline.
- `PERF_DB_POOL_MAX=10 ./loadtest/run.sh reads` sets the backend's pool size.
  The overlay defaults to 5, which reproduces `baseline.md`; the app's own
  default is 10 since `perf/fixes`.
- `SIZES_OUT=sizes-after.json node loadtest/measure-sizes.mjs` writes the size
  report to another file (default `results/sizes.json`).
- `./loadtest/profile.sh <label>` CPU-profiles `GET /api/v1/cutoffs` at 8 req/s
  for 90 s (`RATE`, `DURATION` to change), using `node --cpu-prof` through
  `docker-compose.profile.yml`. It writes `results/profile/<label>-summary.md`
  (self time by category and top functions, via `summarize-profile.mjs`) and
  the k6 output; the `.cpuprofile` itself (open it in Chrome DevTools) is
  git-ignored.

Results after the fixes on `perf/fixes` are in
[`results/after-fixes.md`](results/after-fixes.md).

## Tear down

```bash
docker compose -p cethub-perf -f docker-compose.yml -f loadtest/docker-compose.perf.yml --profile perf down      # keep data
docker compose -p cethub-perf -f docker-compose.yml -f loadtest/docker-compose.perf.yml --profile perf down -v   # wipe data
```

## Caveats

- **The database is local.** Local Postgres has no Singapore round trip: production
  goes Render, then Supabase `ap-southeast-1`, adding several ms per query, and
  more per new TLS connection. DB-bound numbers here are therefore optimistic.
- **There is no CDN.** k6 hits the origin directly. In production, `/cutoffs`
  cache hits are served by the Vercel edge and never reach the backend.
- **The CPU cap is approximate.** The 0.1 CPU limit is a Docker CFS quota on a
  16-core host. Render's free instance is also shared, so treat the two as
  similar, not identical.
