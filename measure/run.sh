#!/usr/bin/env bash
# Each build on a stack of its own, one awake at a time, in turns.
set -euo pipefail
R="$RUNNER_TEMP/results"
mkdir -p "$R"
here="$GITHUB_WORKSPACE/measure"
declare -A P
names=()
stack() { docker ps -aq --filter "label=com.docker.compose.project=${P[$1]}" --filter status=running; }
pg() { docker exec -i "${P[$1]}-postgres-1" psql -U postgres -d sessions -v ON_ERROR_STOP=1 -qAt "${@:2}"; }
for b in $BUILDS; do
  n="${b%%=*}" sha="${b##*=}"
  names+=("$n")
  git worktree add -q --detach "$RUNNER_TEMP/$n" "$sha"
  cd "$RUNNER_TEMP/$n"
  scripts/bun-install.sh --frozen-lockfile >/dev/null
  E2E_COMPOSE_OVERRIDE=tests/e2e/compose.ci-mirror.yml E2E_COMPOSE_CACHE=tests/e2e/compose.ci-cache.yml \
    E2E_UP_ONLY=1 E2E_EXECUTION_SLOT_LIMIT="$SESSIONS" E2E_EXECUTION_SHARED_NETWORK=1 WORKER_IDLE_TIMEOUT_SEC=120 \
    FAKE_MESSAGES_LATENCY=lognormal:1100:4100 E2E_OUT="$RUNNER_TEMP/$n-stack" tests/e2e/run.sh 2>&1 | tail -15
  P[$n]="$(grep -oE 'e2e-[0-9a-f]{10}' "$RUNNER_TEMP/$n-stack/record.txt" | head -1)"
  pg "$n" -c "ALTER SYSTEM SET shared_preload_libraries = 'pg_stat_statements'" -c "ALTER SYSTEM SET pg_stat_statements.track_planning = on"  -c "ALTER SYSTEM SET pg_stat_statements.max = 10000"
  docker restart "${P[$n]}-postgres-1" >/dev/null
  for _ in $(seq 60); do pg "$n" -c "SELECT 1" >/dev/null 2>&1 && break; sleep 1; done
  pg "$n" -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"
  sleep 15
  mkdir -p "$RUNNER_TEMP/try-$n/workers"
  timeout 4 python3 -I "$here/sample.py" "$RUNNER_TEMP/try-$n" "${P[$n]}" || true
  grep -q "postgres" "$RUNNER_TEMP/try-$n/cpu.csv" || { echo "the sampler sees no container"; exit 1; }
  docker pause $(stack "$n") >/dev/null
  docker image ls --format '{{.Repository}} {{.Size}}' | sort -u | tee "$R/images-$n.txt"
  docker image inspect "werft-worker:${P[$n]}" --format '{{len .RootFS.Layers}} layers'
  df -h / | tail -1
done
sed "s/SESSIONS/$SESSIONS/g" "$here/scene.json" >"$RUNNER_TEMP/scene.json"
for round in $(seq "$ROUNDS"); do
  order=("${names[@]}")
  [ $((round % 2)) = 1 ] || order=("${names[1]}" "${names[0]}")
  for n in "${order[@]}"; do
    D="$R/$n-$round"
    mkdir -p "$D/workers"
    docker unpause $(docker ps -q --filter "label=com.docker.compose.project=${P[$n]}" --filter status=paused) >/dev/null
    sleep 12
    pg "$n" -c "SELECT pg_stat_statements_reset()" >/dev/null
    python3 -I "$here/sample.py" "$D" "${P[$n]}" &
    sampler=$!
    (
      cd "$RUNNER_TEMP/$n"
      set +x
      . "$RUNNER_TEMP/$n-stack/vars.sh"
      export WORKER_IDLE_TIMEOUT_SEC=120 FAKE_MESSAGES_LATENCY=lognormal:1100:4100
      export PATH="$here/bin:$PATH"
      bun run scripts/seat-load/main.ts --scenario "$RUNNER_TEMP/scene.json" --out "$D/result.json"
    ) >"$D/tool.log" 2>&1 || { tail -30 "$D/tool.log"; [ "$round" != 1 ] || exit 1; }
    kill "$sampler" || true
    wait "$sampler" || true
    pg "$n" -c "COPY (SELECT r.rolname, s.calls, round(s.total_plan_time::numeric,1) plan_ms, round(s.total_exec_time::numeric,1) exec_ms, s.plans, length(s.query) len, left(regexp_replace(s.query, '\s+', ' ', 'g'), 300) q FROM pg_stat_statements s JOIN pg_roles r ON r.oid = s.userid ORDER BY s.total_plan_time + s.total_exec_time DESC) TO STDOUT WITH CSV HEADER" >"$D/statements.csv"
    for s in scheduler api slack; do docker logs --since 15m --timestamps "${P[$n]}-$s-1" >"$D/$s.log" 2>&1; done
    docker pause $(stack "$n") >/dev/null
    python3 -I "$here/report.py" "$D" || true
  done
done
python3 -I "$here/report.py" --all "$R"
