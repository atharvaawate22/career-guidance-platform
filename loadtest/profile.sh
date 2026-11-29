#!/usr/bin/env bash
# CPU-profiles GET /api/v1/cutoffs under load on the resource-limited backend.
#   ./loadtest/profile.sh <label>      (from the repo root; RATE, DURATION optional)
# Rebuilds the image from the current backend/ source, restarts it under
# node --cpu-prof, flushes Redis, runs profile-cutoffs.js, stops the backend
# (SIGTERM -> clean exit writes the profile), summarizes it, then restarts the
# backend normally.
set -euo pipefail
LABEL=${1:?label}
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1
export POSTGRES_PORT=${POSTGRES_PORT:-55432}
BASE="-p cethub-perf -f docker-compose.yml -f loadtest/docker-compose.perf.yml"
PROF="$BASE -f loadtest/docker-compose.profile.yml"
OUT=loadtest/results/profile
mkdir -p "$OUT"
rm -f "$OUT"/*.cpuprofile

docker compose $PROF --profile perf build backend-perf >/dev/null
rm -f "$OUT"/*.cpuprofile
docker compose $PROF --profile perf up -d --force-recreate --no-deps backend-perf >/dev/null
sleep 10  # let the old container go away before polling the port
for _ in $(seq 1 60); do
  curl -s localhost:5055/api/v1/ready | grep -q '"ready":true' && break
  sleep 2
done
docker exec cethub-redis redis-cli FLUSHALL >/dev/null

docker compose $BASE --profile perf run --rm --no-deps \
  ${RATE:+-e RATE=$RATE} ${DURATION:+-e DURATION=$DURATION} \
  k6 run --quiet --summary-trend-stats "med,p(95),p(99)" profile-cutoffs.js | tee "$OUT/$LABEL-k6.txt"

docker compose $PROF --profile perf stop -t 300 backend-perf >/dev/null
F=$(ls -t "$OUT"/*.cpuprofile | head -1)
mv "$F" "$OUT/$LABEL.cpuprofile"
node loadtest/summarize-profile.mjs "$OUT/$LABEL.cpuprofile" "$OUT/$LABEL-summary.md"

docker compose $BASE --profile perf up -d --force-recreate --no-deps backend-perf >/dev/null
