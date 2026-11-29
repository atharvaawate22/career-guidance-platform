# CET Hub backend: load baseline (before any changes)

Measured on 2026-11-29, on branch `perf/baseline`, with no app code changed.
The commands are in [`../README.md`](../README.md). Raw per-level data is in
`raw/*-levels.json`, `raw/*-summary.json` and `raw/*-backendlog.txt`.

## Headline

| Script | Highest rate within thresholds | p50 / p95 / p99 at that rate | Error rate at that rate | What failed first |
|---|---|---|---|---|
| `reads.js` | **10 req/s** | 14 / 221 / 414 ms | 0.0% | **CPU**: pinned at the 0.1-core cap from 15 req/s, then DB pool connect timeouts (500s), then 30 s timeouts |
| `predict.js` | **30 req/s** | 8 / 340 / 476 ms | 0.0% | **CPU** at 30–40 req/s, then DB pool connect timeouts: 70–94% HTTP 500 from 60 req/s |
| `mixed.js` (70/30) | **15 req/s** | 59 / 630 / 931 ms | 0.0% | **CPU** at 15–20 req/s, then pool connect timeouts and 30 s timeouts |

Thresholds are `p(95) < 1500 ms` and `http_req_failed < 1%`. A level passes only
if both hold and k6 dropped no iterations. "Highest rate" is the top of the
unbroken run of passing levels from 5 req/s.

**The rate limiter returned no 429s, there were no statement timeouts, and there
were no OOM kills or restarts.** Peak memory was 134 MiB of 512 MiB.

## Test setup

**Backend**
- The production Docker image (`backend/Dockerfile`, `node dist/server.js`), one process.
- Capped at `cpus: 0.1` and `mem_limit: 512m` (Docker CFS quota, 16-core host).
- `NODE_ENV=production`, `DB_POOL_MAX=5`, all other pool and timeout settings at their defaults.
- Redis caching on, as in production.

**Database**
- `pgvector/pgvector:pg16` from the root `docker-compose.yml`, with TLS on, plus `redis:7-alpine`.
- Data comes from the real parsed CAP PDFs in `scripts/parsed/`, loaded with the repo's own loaders:

  | Year | Rows in `cutoffs` |
  |---|---|
  | 2025 | 92,050 (matches the production figure in migration 025) |
  | 2026 | 103,085 (the active year, and the API default) |

  That's 390 colleges and 2,374 courses. All 24 migrations were applied, which includes the seeded FAQs.

**Load**
- `ramping-arrival-rate`, stepping through 5, 10, 15, 20, 30, 40, 60, 80, 100 and 120 req/s.
- Each step is a 5 s ramp plus a 40 s hold. Statistics come from the hold windows only.
- The k6 request timeout is 30 s.

**Clean start per run:** Redis was flushed and the backend restarted before each
script. Predictor requests use 7-decimal percentiles, so almost all of them miss
the cache, as in production. Read-cache hit rates are in the per-level tables.

**The route `/colleges` doesn't exist.** The reads mix uses
`/api/v1/cutoffs/college/:code`, which serves the per-college page data.

**Rate limiters:** the limits were not raised, and no bypass was added to the code. The perf container sets the
existing `TRUST_PROXY=true` env var. Each simulated user (15 consecutive
requests) sends its own `X-Forwarded-For` IP, so every user has their own
limiter bucket, just as distinct real visitors do. Without this, every request
would share k6's one IP, and the 30/min predict limit alone would cap the test
at 0.5 req/s. The result was zero 429s.

## Per-level results

CPU is shown as % of one core, so **10% is the 0.1-CPU cap**. "pg active" is the
peak number of running Postgres queries, sampled every ~2 s. In "dropped iters",
k6 couldn't start a request because all its virtual users were stuck waiting:
the server was saturated.

### reads.js

| target req/s | achieved req/s | p50 ms | p95 ms | p99 ms | errors | 429 | timeouts | dropped iters | cache hit | CPU avg/max | mem max MiB | pg active | pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 5 | 5.0 | 7 | 169 | 370 | 0.0% | 0 | 0 | 0 | 32% | 4.6 / 7.8 | 51 | 1 | yes |
| 10 | 10.0 | 14 | 221 | 414 | 0.0% | 0 | 0 | 0 | 49% | 7.7 / 10.0 | 56 | 1 | yes |
| 15 | 14.6 | 705 | 1802 | 2532 | 0.0% | 0 | 0 | 0 | 50% | 9.9 / 10.6 | 59 | 1 | no |
| 20 | 14.1 | 3193 | 10744 | 25693 | 4.1% | 0 | 1 | 118 | 64% | 9.9 / 10.7 | 66 | 0 | no |
| 30 | 21.9 | 7219 | 30001 | 30001 | 32.6% | 0 | 191 | 162 | 66% | 9.9 / 11.0 | 66 | 2 | no |
| 40 | 29.4 | 7351 | 30001 | 30001 | 43.1% | 0 | 441 | 213 | 66% | 9.9 / 10.9 | 70 | 0 | no |
| 60 | 40.7 | 1231 | 18816 | 28989 | 55.9% | 0 | 684 | 611 | 64% | 9.9 / 10.8 | 71 | 1 | no |
| 80 | 43.3 | 1299 | 10446 | 28988 | 55.8% | 0 | 733 | 1470 | 67% | 10.0 / 10.6 | 75 | 2 | no |
| 100 | 45.7 | 1091 | 10645 | 28970 | 57.6% | 0 | 819 | 2172 | 70% | 9.9 / 10.9 | 78 | 0 | no |
| 120 | 41.8 | 1479 | 18755 | 28975 | 57.8% | 0 | 718 | 3096 | 71% | 10.0 / 11.4 | 81 | 0 | no |

- **Whole run:** 12,640 requests: 6,686 × 200, 501 × 500, and 5,453 with no response (timeout or connection failure).
- **Backend log:** 542 pool connect timeouts, 2,366 slow-query warnings (≥ 250 ms), 0 statement timeouts.

### predict.js

| target req/s | achieved req/s | p50 ms | p95 ms | p99 ms | errors | 429 | timeouts | dropped iters | CPU avg/max | mem max MiB | pg active | pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 5 | 5.0 | 7 | 25 | 520 | 0.0% | 0 | 0 | 0 | 3.1 / 9.6 | 49 | 0 | yes |
| 10 | 10.0 | 7 | 69 | 273 | 0.0% | 0 | 0 | 0 | 5.1 / 8.0 | 52 | 1 | yes |
| 15 | 15.0 | 7 | 120 | 418 | 0.0% | 0 | 0 | 0 | 6.5 / 8.8 | 53 | 0 | yes |
| 20 | 20.0 | 7 | 247 | 544 | 0.0% | 0 | 0 | 0 | 8.3 / 10.0 | 55 | 1 | yes |
| 30 | 30.1 | 8 | 340 | 476 | 0.0% | 0 | 0 | 0 | 9.9 / 11.1 | 56 | 0 | yes |
| 40 | 33.6 | 1930 | 4883 | 5188 | 0.0% | 0 | 0 | 116 | 10.0 / 10.9 | 59 | 3 | no |
| 60 | 45.9 | 6696 | 12415 | 18969 | 70.2% | 0 | 0 | 330 | 10.0 / 11.2 | 75 | 0 | no |
| 80 | 70.8 | 7137 | 18506 | 30000 | 94.5% | 0 | 67 | 250 | 10.0 / 11.9 | 96 | 0 | no |
| 100 | 76.6 | 6981 | 30000 | 30001 | 93.4% | 0 | 236 | 994 | 9.9 / 10.7 | 111 | 0 | no |
| 120 | 82.9 | 7057 | 30000 | 30001 | 94.2% | 0 | 287 | 1522 | 10.1 / 11.2 | 134 | 0 | no |

- **Whole run:** 17,817 requests: 6,656 × 200, 10,406 × 500, and 755 with no response.
- **Backend log:** 6,684 pool connect timeouts, 5,350 slow-query warnings, 0 statement timeouts.
- The "achieved" rate climbs above 60 req/s only because fast 500s replace real answers.

### mixed.js (70% reads / 30% predict)

| target req/s | achieved req/s | p50 ms | p95 ms | p99 ms | errors | 429 | timeouts | dropped iters | cache hit | CPU avg/max | mem max MiB | pg active | pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 5 | 5.0 | 8 | 125 | 230 | 0.0% | 0 | 0 | 0 | 20% | 4.3 / 9.6 | 52 | 0 | yes |
| 10 | 9.9 | 10 | 383 | 580 | 0.0% | 0 | 0 | 0 | 45% | 7.9 / 10.8 | 56 | 1 | yes |
| 15 | 15.0 | 59 | 630 | 931 | 0.0% | 0 | 0 | 0 | 44% | 9.0 / 10.8 | 56 | 0 | yes |
| 20 | 16.0 | 4101 | 11808 | 12906 | 9.4% | 0 | 0 | 72 | 63% | 9.9 / 10.7 | 67 | 0 | no |
| 30 | 24.0 | 7301 | 14844 | 24216 | 43.9% | 0 | 0 | 128 | 81% | 10.1 / 11.1 | 71 | 0 | no |
| 40 | 30.7 | 8245 | 30000 | 30001 | 55.1% | 0 | 174 | 186 | 83% | 9.7 / 10.7 | 81 | 2 | no |
| 60 | 39.5 | 8422 | 30001 | 30001 | 63.6% | 0 | 478 | 519 | 80% | 9.7 / 11.0 | 88 | 1 | no |
| 80 | 49.2 | 2075 | 15185 | 27972 | 69.0% | 0 | 669 | 1232 | 81% | 10.0 / 11.2 | 95 | 0 | no |
| 100 | 50.2 | 2164 | 14773 | 28968 | 67.9% | 0 | 674 | 1995 | 84% | 9.8 / 10.7 | 101 | 0 | no |
| 120 | 51.2 | 2082 | 14865 | 28986 | 66.6% | 0 | 687 | 2737 | 86% | 9.9 / 10.8 | 103 | 2 | no |

- **Whole run:** 13,767 requests: 6,182 × 200, 3,448 × 500, and 4,137 with no response.
- **Backend log:** 2,271 pool connect timeouts, 1,732 slow-query warnings.

The backend log's "5xx responses logged" count in `raw/*-backendlog.txt` is
about double the real figure, because every request is logged twice (`pino-http`
and `requestLogger`). Use the k6 status counts above instead.

## What failed, in order

1. **CPU came first in every script.** The container sits at its 0.1-core cap (9.9–10%) from:

   | Script | CPU pinned from |
   |---|---|
   | reads | 15 req/s |
   | mixed | 15–20 req/s |
   | predict | 30–40 req/s |

   Latency breaks as soon as CPU pins. Before that, the p95 is under 1 s.
2. **Database pool connect timeouts came next. Postgres wasn't the cause.** Once
   the event loop is starved, requests wait more than 5 s for one of the 5 pool
   connections (`DB_POOL_CONNECTION_TIMEOUT_MS`), and that becomes an HTTP 500.
   Meanwhile Postgres was mostly idle: at most 3 active queries in any sample,
   and no statement timeouts. Connections are held by a CPU-starved Node
   process, not by slow SQL.
3. **Then k6's 30 s timeouts and connection failures** (`dial: i/o timeout`):
   the process can't even accept new sockets in time.
4. **Not seen:** 429s, statement timeouts, OOM or restarts.

**Why reads saturate at a third of predict's rate:** the response size.
- A filtered `/cutoffs` response averages 179 KB and an unfiltered one 239 KB, against about 29 KB for `/predict`. Size figures are below.
- Read cache hit rates climbed to 64–86% and still didn't help, which points to building and sending these large JSON bodies as the CPU cost, not the SQL. A Redis hit still runs `JSON.parse` on the cached value and then serializes it again in `res.json`.
- That's an inference from these numbers. I didn't profile it.

**Translating to users (rough):** the sustained mixed rate of 15 req/s is
about 54,000 requests an hour. At 15 requests per user, that's about **3,600
users an hour, but only if they arrive evenly**. A burst above about 15 req/s
(for example a results-day spike) tips the instance into the failure cascade
above, and it doesn't recover until the load drops.

## Data transfer per request and per user

There are two measurements:
- **k6 `data_received`**: bytes off the wire during the load runs, headers included. Because so many requests failed, the table reports it **per successful (2xx) response**. Divided over all requests it gives a misleadingly low number, shown in brackets: reads 71.7 KB, predict 10.8 KB, mixed 56.4 KB.
- **Saved responses** (`measure-sizes.mjs`): 300 reads and 300 predict responses from the same request mix, replayed on an idle backend. Each body was saved under `samples/` (git-ignored) and measured as served and after gzip at level 6. Headers (~1.1 KB per response) are counted in both columns.

The backend has no compression middleware, so every response is currently served
uncompressed. One simulated user is 15 requests.

| Traffic | Source | Per request | Per user (15 req) | Per 1,000 users |
|---|---|---|---|---|
| **reads** | k6 `data_received` | 135.6 KB | 1.99 MB | 1.94 GB |
| | saved responses, raw | 129.2 KB | 1.89 MB | 1.85 GB |
| | saved responses, **gzip** | **14.8 KB** | **0.22 MB** | **0.21 GB** |
| **predict** | k6 `data_received` | 28.8 KB | 0.42 MB | 0.41 GB |
| | saved responses, raw | 30.4 KB | 0.45 MB | 0.44 GB |
| | saved responses, **gzip** | **6.0 KB** | **0.09 MB** | **0.09 GB** |
| **mixed 70/30** | k6 `data_received` | 125.7 KB* | 1.84 MB* | 1.80 GB* |
| | saved responses, raw (weighted) | 99.6 KB | 1.46 MB | 1.42 GB |
| | saved responses, **gzip** (weighted) | **12.1 KB** | **0.18 MB** | **0.17 GB** |

\* The k6 mixed figure is skewed toward reads: predict failed more often under
load, so successful responses were mostly large reads. The weighted
saved-response row is the better estimate for a 70/30 user.

**Gzip shrinks read bodies to 10.6% of their size and predict bodies to 16.9%,**
about 8.7× less bandwidth for a typical mixed user. Per endpoint (saved responses):

| Endpoint | Share of reads | Avg body | Avg gzip | Max body |
|---|---|---|---|---|
| `/cutoffs` filtered | 45% | 178.6 KB | 18.0 KB | 251.0 KB |
| `/cutoffs` unfiltered | 10% | 238.7 KB | 20.9 KB | 238.7 KB |
| `/cutoffs/college/:code` | 14% | 132.7 KB | 11.7 KB | 249.9 KB |
| `/cutoffs/meta` | 15% | 32.6 KB | 8.4 KB | 40.4 KB |
| `/faqs` | 17% | 9.7 KB | 4.0 KB | 9.7 KB |
| `/predict` | — | 29.4 KB | 5.0 KB | 212.7 KB |

The reads row is the average over the shares above. The 20% unfiltered share
applies within `/cutoffs` calls (55% of reads), so unfiltered is about 10% of
all reads. In production, `/cutoffs` cache hits are served by the Vercel edge,
which compresses for the browser, but the Render-to-Vercel hop and every other
endpoint are still uncompressed.

## Caveats

- **The DB is local, so DB-bound numbers look better than production.** Local
  Postgres has no Singapore round trip. Production goes Render, then Supabase
  `ap-southeast-1` through Supavisor, which adds network latency to every query
  and more to every new TLS connection. Each request holds a pool connection
  longer there, so pool exhaustion will start at a lower request rate than here.
- **There is no CDN.** k6 hits the origin directly. In production, Vercel's edge
  absorbs repeat `/cutoffs` reads, so real read capacity per instance is higher
  for those. Predict (POST) and the other endpoints always reach the origin.
- **The CPU cap is approximate.** 0.1 CPU here is a CFS quota on a fast 16-core
  desktop. Render's free instance is also shared and may be slower per cycle.
- **The cache starts cold.** Redis was flushed before each run. Long-running
  production has a warmer cache for reads, though the cache hits here still
  didn't lift the CPU ceiling.
- **Each run was done once.** Treat the numbers as ±1 step on the 5 → 120 ladder.
