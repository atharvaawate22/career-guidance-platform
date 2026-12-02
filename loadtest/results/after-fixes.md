# CET Hub backend: load after the performance fixes

Measured on 2026-11-29 on branch `perf/fixes`, with the same machine, data,
container limits (0.1 CPU, 512 MB), request mix and thresholds as
[`baseline.md`](baseline.md). Raw per-level data: `raw/after-*` (pool 10, the
new default) and `raw/after-pool5-*` (pool 5, same as the baseline).

## Headline

Highest arrival rate where every level up to it held `p95 < 1500 ms`, under 1%
errors and no dropped iterations:

| Script | Baseline (pool 5) | After fixes, pool 5 | After fixes, pool 10 (new default) | p50 / p95 / p99 at that rate (pool 10) |
|---|---|---|---|---|
| `reads.js` | 10 req/s | **60 req/s** | **60 req/s** | 43 / 429 / 679 ms |
| `predict.js` | 30 req/s | 30 req/s | 30 req/s | 29 / 529 / 695 ms |
| `mixed.js` (70/30) | 15 req/s | **40 req/s** | **40 req/s** | 21 / 472 / 751 ms |

- **Reads: 6× the sustained rate. Mixed traffic: 2.7×.** Predict is unchanged:
  it was not the target of these fixes (see "Why predict did not move").
- At the baseline's own ceilings the latency is far lower now: reads at 10 req/s
  went from p95 221 ms to 19 ms, mixed at 15 req/s from 630 ms to 85 ms.
- Still no 429s, no statement timeouts, no restarts or OOM kills. Peak memory
  171 MiB of 512 (baseline 134): the in-process caches hold the hot responses.
- **In users (rough, same method as the baseline):** 40 req/s mixed is about
  144,000 requests an hour, so about **9,600 users an hour arriving evenly**
  (baseline: 3,600).

## Gain per fix

Each fix is its own commit. Where a fix could be isolated, it was measured on
its own; the rest are correctness/safety changes this load test can't show.

| # | Fix | Commit | Measured effect |
|---|---|---|---|
| 1 | Rate limiters fail open on Redis errors | `803fced` | Not visible under load (Redis never failed). Test: a store whose commands reject now gives 200, was 500. |
| 2 | `DB_POOL_MAX` default 5 → 10; transaction-pooler safety | `451e56a` | **No change in passing rate** (CPU-bound either way). It changes how overload fails: reads past saturation went from 1,884 HTTP 500s (pool 5) to 14 (pool 10), predict served 8,886 successful responses instead of 6,461. Pool connect timeouts in the reads run: 1,927 → 14. |
| 3 | In-process LRU + single-flight; lossless predictor key | `90c33d5` | `/cutoffs` profile at 8 req/s: p95 3.6 s → 2.4 s, p50 832 → 789 ms; CPU unchanged (it removed Redis I/O, not the JSON work). Test: 20 concurrent requests for one cold key → 1 Redis GET and 1 DB query (was 20 and 20). Its first predictor version regressed predict (see below), fixed in `9192704`. |
| 7 | Cache and send serialized JSON | `36a3bef` | `/cutoffs` profile at 8 req/s: **p95 2.4 s → 0.51 s, p50 789 → 14 ms, busy CPU 84 s → 36 s** for the same 721 requests. The biggest single gain. |
| 4 | `/cutoffs` pages of 100 (was up to 500), frontend Load more | `e3a3de0` | Filtered `/cutoffs` body 178.6 → 41.4 KB, unfiltered 238.7 → 47.7 KB. |
| 8 | Drop unused fields from the list | `f7f92ce` | Filtered body 41.4 → 31.2 KB, unfiltered 47.7 → 35.1 KB (another ~25%). Average read response 129.2 → 43.2 KB. |
| 5 | Timeouts (fetch, DNS, Calendar, Redis, server) | `f2ddf05` | Not exercised by this mix (no outbound calls). Bounds worst-case call time: Gemini 10 s, embed 5 s, WhatsApp 10 s, DNS 3 s, Redis 500 ms; clients get 30 s to send headers and 120 s to send a request (raised from 30 s in review so 50 MB admin uploads fit). |
| 6 | No gzip in Express; compress at the edge | `77a1937` | Docs only. Gzip on the saved responses: reads 7.2×, predict 5.9× smaller. |
| — | Predictor tiers cached as JSON text | `9192704` | Fixed the fix-3 regression: predict back from 20 to 30 req/s. |

The profile numbers come from `profile.sh`, the same 90 s of `/cutoffs`-only
traffic at 8 req/s (just under the baseline reads ceiling), at three points
in the history: before any caching change, after fix 3, after fix 7. All
three were taken before fixes 4 and 8, so they still served up-to-500-row
responses. Pool size was 5 in all three.

## The profile (fix 7 was conditional on it)

`node --cpu-prof` on the 0.1-CPU container, `GET /api/v1/cutoffs` at 8 req/s.
Summaries: [`profile/*-summary.md`](profile/). "Busy" excludes idle; boot-time
module loading is shown separately because the profile covers the whole process.

| | Before caching changes | After fix 3 | After fix 7 |
|---|---|---|---|
| p50 / p95 | 832 ms / 3.6 s | 789 ms / 2.4 s | 14 ms / 515 ms |
| Busy time (same 721 requests) | 83.3 s | 83.8 s | 36.0 s |
| GC | 32.9 s (40%) | 36.5 s (44%) | 13.1 s (36%) |
| `JSON.parse` inside `cacheGet` | 3.3 s | not in the top 25 (LRU hits skip it) | not in the top 25 |
| `res.json` stringify | 2.9 s | 3.2 s | 0.2 s |
| string → Buffer copy (`writeUtf8String`) | 1.8 s | 1.7 s | 0.3 s |
| Buffer → string decode (`utf8Slice`/`slice`) | 2.5 s | 2.3 s | 0.9 s |
| pg driver + row parsing | 3.1 s | 2.9 s | 1.3 s |

**What dominated CPU before:** garbage collection (40% of busy time), driven
by the large per-request objects and strings, plus the per-request JSON work
around them. Every Redis hit ran `JSON.parse` on a ~200 KB value, `res.json`
serialized it again, Express copied the string into a Buffer and hashed it for
the ETag. Postgres row parsing was under 5%. That confirmed the baseline's
inference, so fix 7 went ahead: the cache now holds the response bytes, and a
hit sends them with the ETag computed once per entry.

Fix 3 alone barely moved CPU: it removed the Redis round trip and the
`JSON.parse`, but `res.json` still re-serialized the cached objects on every
hit, and GC stayed the same.

## A regression found and fixed on the way

The first version of fix 3's predictor change cost predict a third of its
throughput: **30 → 20 req/s** (`raw/regressed-pool5-predict-*`). Almost every
predict request misses the cache (7-decimal percentiles), and each miss now
serialized ~29 KB twice for Redis, once for the new tier cache and once for
the old whole-response cache, on top of `res.json`. Commit `9192704` caches
the tiers as JSON text, splices that one string into the response, and drops
the old whole-response cache. Short re-run, then the full runs below: 30 req/s
again, with CPU per level within ~5% of the baseline.

**Why predict did not move:** each request is a unique query (a 7-decimal
percentile against a rank window), so no cache can help this test mix, and
the work per miss (two indexed queries, building ~29 KB of JSON) is the same
as before. Its ceiling is the 0.1 CPU. The rank-keyed cache does help real
traffic that the test can't model: rank-mode inputs, a student re-submitting,
or two percentiles that estimate the same rank.

## Per-level results (pool 10, the shipped default)

Same columns as the baseline. CPU is % of one core; 10% is the cap.

### reads.js

| target req/s | achieved req/s | p50 ms | p95 ms | p99 ms | errors | 429 | timeouts | dropped iters | cache hit | CPU avg/max | mem max MiB | pg active | pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 5 | 5.0 | 5 | 52 | 172 | 0.0% | 0 | 0 | 0 | 32% | 2.7 / 8.5 | 54 | 0 | yes |
| 10 | 10.0 | 4 | 19 | 118 | 0.0% | 0 | 0 | 0 | 47% | 4.0 / 5.8 | 63 | 1 | yes |
| 15 | 15.0 | 3 | 31 | 201 | 0.0% | 0 | 0 | 0 | 50% | 5.6 / 8.1 | 74 | 0 | yes |
| 20 | 20.0 | 3 | 40 | 192 | 0.0% | 0 | 0 | 0 | 58% | 6.2 / 9.3 | 77 | 1 | yes |
| 30 | 30.0 | 3 | 146 | 283 | 0.0% | 0 | 0 | 0 | 61% | 8.3 / 9.9 | 81 | 0 | yes |
| 40 | 40.0 | 3 | 177 | 352 | 0.0% | 0 | 0 | 0 | 62% | 9.2 / 11.0 | 82 | 0 | yes |
| 60 | 59.7 | 43 | 429 | 679 | 0.0% | 0 | 0 | 0 | 64% | 9.9 / 10.7 | 85 | 1 | yes |
| 80 | 70.9 | 883 | 3687 | 17657 | 0.0% | 0 | 0 | 181 | 68% | 9.8 / 10.6 | 101 | 0 | no |
| 100 | 76.0 | 1104 | 30000 | 30001 | 7.5% | 0 | 214 | 479 | 69% | 10.0 / 10.7 | 118 | 3 | no |
| 120 | 98.2 | 930 | 30000 | 30001 | 19.9% | 0 | 703 | 882 | 68% | 9.9 / 11.0 | 126 | 0 | no |

- **Whole run:** 19,672 requests: 18,290 × 200, 14 × 500, 1,368 with no response (baseline: 6,686 × 200 of 12,640).
- **Backend log:** 14 pool connect timeouts (baseline 542), 0 statement timeouts.

### predict.js

| target req/s | achieved req/s | p50 ms | p95 ms | p99 ms | errors | 429 | timeouts | dropped iters | CPU avg/max | mem max MiB | pg active | pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 5 | 5.0 | 7 | 75 | 476 | 0.0% | 0 | 0 | 0 | 3.0 / 6.3 | 60 | 0 | yes |
| 10 | 10.0 | 8 | 32 | 230 | 0.0% | 0 | 0 | 0 | 5.3 / 10.0 | 81 | 1 | yes |
| 15 | 15.0 | 7 | 110 | 344 | 0.0% | 0 | 0 | 0 | 6.9 / 9.9 | 84 | 1 | yes |
| 20 | 20.0 | 7 | 353 | 699 | 0.0% | 0 | 0 | 0 | 8.5 / 10.2 | 88 | 1 | yes |
| 30 | 30.2 | 29 | 529 | 695 | 0.0% | 0 | 0 | 0 | 9.9 / 11.1 | 94 | 2 | yes |
| 40 | 31.3 | 3138 | 6434 | 7185 | 0.0% | 0 | 0 | 173 | 10.1 / 11.7 | 95 | 2 | no |
| 60 | 37.1 | 9567 | 25204 | 30000 | 41.1% | 0 | 45 | 457 | 9.9 / 10.6 | 106 | 0 | no |
| 80 | 56.7 | 10769 | 30001 | 30001 | 65.6% | 0 | 529 | 903 | 10.1 / 11.6 | 119 | 0 | no |
| 100 | 56.0 | 9688 | 26942 | 30000 | 67.5% | 0 | 440 | 1760 | 9.9 / 11.6 | 121 | 0 | no |
| 120 | 61.0 | 9785 | 26927 | 29000 | 69.1% | 0 | 505 | 2343 | 10.1 / 10.6 | 135 | 3 | no |

- **Whole run:** 15,180 requests: 8,886 × 200, 4,051 × 500, 2,243 with no response (baseline: 6,656 × 200, 10,406 × 500).
- **Backend log:** 3,928 pool connect timeouts (baseline 6,684).

### mixed.js (70% reads / 30% predict)

| target req/s | achieved req/s | p50 ms | p95 ms | p99 ms | errors | 429 | timeouts | dropped iters | cache hit | CPU avg/max | mem max MiB | pg active | pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 5 | 5.0 | 6 | 22 | 284 | 0.0% | 0 | 0 | 0 | 30% | 2.7 / 6.6 | 55 | 0 | yes |
| 10 | 10.0 | 6 | 31 | 133 | 0.0% | 0 | 0 | 0 | 36% | 4.5 / 7.2 | 68 | 0 | yes |
| 15 | 15.0 | 5 | 85 | 251 | 0.0% | 0 | 0 | 0 | 56% | 6.2 / 10.7 | 85 | 1 | yes |
| 20 | 20.0 | 5 | 65 | 260 | 0.0% | 0 | 0 | 0 | 57% | 7.3 / 10.4 | 100 | 0 | yes |
| 30 | 30.0 | 5 | 231 | 505 | 0.0% | 0 | 0 | 0 | 59% | 9.1 / 10.1 | 113 | 3 | yes |
| 40 | 40.0 | 21 | 472 | 751 | 0.0% | 0 | 0 | 0 | 58% | 9.7 / 10.5 | 115 | 2 | yes |
| 60 | 52.4 | 1606 | 5713 | 6493 | 0.0% | 0 | 0 | 149 | 66% | 9.9 / 11.0 | 128 | 0 | no |
| 80 | 57.2 | 5672 | 18230 | 30000 | 23.5% | 0 | 65 | 455 | 69% | 9.9 / 10.5 | 142 | 0 | no |
| 100 | 77.7 | 6316 | 30001 | 30001 | 47.4% | 0 | 573 | 803 | 73% | 10.0 / 11.4 | 156 | 1 | no |
| 120 | 81.4 | 5474 | 12285 | 28982 | 40.8% | 0 | 553 | 1534 | 72% | 9.8 / 10.6 | 168 | 0 | no |

- **Whole run:** 18,179 requests: 14,141 × 200, 2,314 × 500, 1,724 with no response (baseline: 6,182 × 200 of 13,767).
- **Backend log:** 1,912 pool connect timeouts (baseline 2,271).

### Pool 5 runs (isolating the code changes)

Same image, `DB_POOL_MAX=5` as in the baseline. Full tables in `raw/after-pool5-*-levels.json`.

| Script | Passing rate | p95 at that rate | Whole run 200 / 500 / no response | Pool connect timeouts |
|---|---|---|---|---|
| reads | 60 req/s | 436 ms | 17,557 / 1,884 / 868 | 1,927 |
| predict | 30 req/s | 610 ms | 6,461 / 10,789 / 35 | 5,691 |
| mixed | 40 req/s | 304 ms | 13,919 / 4,665 / 1,109 | 3,452 |

The pool-5 reads run used the image built before `9192704`, which changed only
the predictor; the reads mix never calls it.

## What fails now, in order

1. **CPU, still first.** It now pins at much higher rates:

   | Script | Baseline: CPU pinned from | After: CPU pinned from |
   |---|---|---|
   | reads | 15 req/s | 60 req/s |
   | mixed | 15–20 req/s | 40–60 req/s |
   | predict | 30–40 req/s | 30–40 req/s |

2. **Then queueing.** With pool 10, the reads run had almost no pool timeouts
   (14). Requests waited in Node instead, so overload shows up as latency
   and k6's 30 s timeouts rather than fast 500s. Predict, whose requests
   each hold a connection for two queries, still hits pool connect timeouts
   past 40 req/s.
3. **Postgres was never the bottleneck:** at most 3 active queries in any
   sample, no statement timeouts, the same as the baseline.

## Data transfer per request and per user

Saved responses from `measure-sizes.mjs` (300 seeded reads and 300 predicts on
an idle backend, headers included), in [`sizes-after-fixes.json`](sizes-after-fixes.json).
The baseline figures are from [`sizes.json`](sizes.json).

| Traffic | | Per request | Per user (15 req) | Per 1,000 users |
|---|---|---|---|---|
| **reads** | baseline raw | 129.2 KB | 1.89 MB | 1.85 GB |
| | **after, raw** | **43.2 KB** | **0.63 MB** | **0.62 GB** |
| | after, gzip | 7.0 KB | 0.10 MB | 0.10 GB |
| **predict** | baseline raw | 30.4 KB | 0.45 MB | 0.44 GB |
| | after, raw | 30.4 KB | 0.45 MB | 0.44 GB |
| | after, gzip | 6.0 KB | 0.09 MB | 0.09 GB |
| **mixed 70/30** | baseline raw | 99.6 KB | 1.46 MB | 1.42 GB |
| | **after, raw** | **39.4 KB** | **0.58 MB** | **0.56 GB** |
| | after, gzip | 6.7 KB | 0.10 MB | 0.10 GB |

k6 `data_received` per successful response during the pool-10 load runs:
reads 46.2 KB (baseline 135.6), predict 26.9 KB (28.8), mixed 42.6 KB (125.7).

Per endpoint:

| Endpoint | Baseline avg body | After fix 4 (100 rows) | After fix 8 (trimmed fields) | Gzip now |
|---|---|---|---|---|
| `/cutoffs` filtered | 178.6 KB | 41.4 KB | **31.2 KB** | 4.3 KB |
| `/cutoffs` unfiltered | 238.7 KB | 47.7 KB | **35.1 KB** | 4.3 KB |
| `/cutoffs/college/:code` | 132.7 KB | 132.7 KB | 132.7 KB | 11.7 KB |
| `/cutoffs/meta` | 32.6 KB | 32.6 KB | 32.6 KB | 8.4 KB |
| `/faqs` | 9.7 KB | 9.7 KB | 9.7 KB | 4.0 KB |
| `/predict` | 29.4 KB | 29.4 KB | 29.4 KB | 5.0 KB |

The college page is unchanged on purpose: the server-rendered college pages
need every row, and it is cached at the Vercel edge. No gzip was added to
Express (fix 6): Vercel's edge compresses browser reads that go through the
`/api/*` proxy.

## Frontend check

The explorer was run locally (`next dev` against this backend) after fixes 4
and 8: a search shows "Showing 100 of 70,027 results" with a "Load 100 more"
button, and each click fetches the next page (`offset=100…400`). At 500 rows
the button goes away and the existing "First 500 shown — add filters" notice
appears. Result cards render all their fields. Client-side sorting applies to
the rows loaded so far, as it did to the first 500 before; the explorer says
so when a non-default sort is chosen.

## Caveats

Everything in the baseline's caveats still applies: local Postgres (no
Singapore round trip), no CDN in front of k6, an approximate CPU cap, one run
per configuration. In addition:

- **The in-process cache helps more here than it may in production.** The test
  runs one instance for 8 minutes. Render's free instance sleeps and restarts,
  which empties the LRU, and the 5-minute memory TTL bounds what it holds.
  Redis still holds every entry for 6 h, and a Redis hit no longer pays for
  `JSON.parse` / `res.json`, so most of the gain survives a cold LRU.
- **The pool-10 gain will be larger in production.** Locally a query takes a
  few ms; through Supavisor from Render each one holds its connection for a
  network round trip, so 5 connections run out sooner there than here.
- **The transaction-pooler path (port 6543) was not load-tested**, only unit
  tested. Locally the backend connects to Postgres directly.
- **Cache hit rates are similar to the baseline's** (the same seeded mix), so
  the gain comes from what a hit costs, not from more hits.
