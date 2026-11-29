#!/usr/bin/env bash
# Runs one k6 script against the resource-limited backend from a clean start:
# flushes Redis, restarts the backend (empty in-process caches, fresh heap),
# samples resources, runs k6, then summarizes the backend log and analyzes.
#   ./loadtest/run.sh reads|predict|mixed     (from the repo root)
# Optional: LABEL=<name> writes results under that name instead of the
# script's (e.g. LABEL=after-reads); PERF_DB_POOL_MAX changes the pool size.
set -euo pipefail
SCRIPT=${1:?reads|predict|mixed}
NAME=${LABEL:-$SCRIPT}
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1
export POSTGRES_PORT=${POSTGRES_PORT:-55432}
C="docker compose -p cethub-perf -f docker-compose.yml -f loadtest/docker-compose.perf.yml --profile perf"
RAW=loadtest/results/raw
mkdir -p "$RAW"

docker exec cethub-redis redis-cli FLUSHALL >/dev/null
# Recreate (not just restart) so a changed PERF_DB_POOL_MAX takes effect.
$C up -d --force-recreate --no-deps backend-perf >/dev/null
sleep 5
for _ in $(seq 1 60); do
  curl -s localhost:5055/api/v1/ready | grep -q '"ready":true' && break
  sleep 2
done
SINCE=$(date -u +%Y-%m-%dT%H:%M:%SZ)

bash loadtest/monitor.sh "$RAW/$NAME-monitor.csv" &
MON=$!
trap 'kill $MON 2>/dev/null || true' EXIT

set +e
$C run --rm --no-deps -e K6_CSV_TIME_FORMAT=unix_milli -e SUMMARY_LABEL="$NAME" \
  ${LEVELS:+-e LEVELS=$LEVELS} ${HOLD:+-e HOLD=$HOLD} ${RAMP:+-e RAMP=$RAMP} \
  k6 run --quiet --out "csv=results/raw/$NAME.csv.gz" "$SCRIPT.js"
K6_EXIT=$?
set -e
kill $MON 2>/dev/null || true

LOG="$RAW/$NAME-backendlog.txt"
docker logs --since "$SINCE" cethub-perf-backend-perf-1 > "$RAW/$NAME-backend.log" 2>&1 || true
{
  echo "k6 exit code: $K6_EXIT (99 = a threshold was crossed)"
  echo "pool connect timeouts:      $(grep -c 'timeout exceeded when trying to connect' "$RAW/$NAME-backend.log" || true)"
  echo "statement timeouts:         $(grep -c 'canceling statement due to statement timeout' "$RAW/$NAME-backend.log" || true)"
  echo "slow query warnings:        $(grep -c 'Slow database query detected' "$RAW/$NAME-backend.log" || true)"
  echo "database query errors:      $(grep -c 'Database query error' "$RAW/$NAME-backend.log" || true)"
  echo "5xx responses logged:       $(grep -cE '"statusCode":5[0-9][0-9]' "$RAW/$NAME-backend.log" || true)"
  echo "429 responses logged:       $(grep -c '"statusCode":429' "$RAW/$NAME-backend.log" || true)"
  echo "container restarts / OOM:   $(docker inspect -f 'restarts={{.RestartCount}} oomkilled={{.State.OOMKilled}}' cethub-perf-backend-perf-1)"
} | tee "$LOG"
# The full backend log is large and per-run; keep it out of git.
gzip -f "$RAW/$NAME-backend.log"

(cd loadtest && node analyze.mjs "results/raw/$NAME.csv.gz" "results/raw/$NAME-monitor.csv")
