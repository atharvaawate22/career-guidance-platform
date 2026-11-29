#!/usr/bin/env bash
# Samples the backend container's CPU and memory plus the number of active
# Postgres backends every ~2 s until killed. Output CSV:
#   epoch_ms,cpu_percent_of_one_core,mem_mib,pg_active_queries
# Usage: ./monitor.sh results/raw/reads-monitor.csv &
set -u
OUT=${1:?output csv}
BACKEND=${BACKEND_CONTAINER:-cethub-perf-backend-perf-1}
PG=${PG_CONTAINER:-cethub-postgres}
echo "epoch_ms,cpu_pct,mem_mib,pg_active" > "$OUT"
while true; do
  ts=$(date +%s%3N)
  stats=$(docker stats --no-stream --format '{{.CPUPerc}},{{.MemUsage}}' "$BACKEND" 2>/dev/null)
  cpu=${stats%%,*}; cpu=${cpu%\%}
  mem=${stats#*,}; mem=${mem%% /*}
  case "$mem" in
    *GiB) mem=$(awk "BEGIN{print ${mem%GiB}*1024}") ;;
    *MiB) mem=${mem%MiB} ;;
    *KiB) mem=$(awk "BEGIN{print ${mem%KiB}/1024}") ;;
  esac
  active=$(docker exec "$PG" psql -U postgres -d career_guidance -tAc \
    "select count(*) from pg_stat_activity where datname='career_guidance' and state='active' and pid<>pg_backend_pid()" 2>/dev/null)
  echo "$ts,${cpu:-},${mem:-},${active:-}" >> "$OUT"
done
