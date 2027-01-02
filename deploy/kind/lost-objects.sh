#!/usr/bin/env bash
# Runs the documented recovery for an emptied checkpoint bucket on kind, as
# written, and prints what each line says. Throwaway cluster and fake model.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
: "${CHART_PACKAGE:?}" "${WANT_CONTROL_HOST:?}" "${WANT_CHART_SHA256:?}"
export CLUSTER_NAME=lost-objects NAMESPACE=werft RELEASE=werft KIND_MODEL=fake CHART_PACKAGE
export STATE_DIR="${STATE_DIR:-$RUNNER_TEMP/kind}"
export KUBECONFIG="$STATE_DIR/kubeconfig"
. "$here/lib.sh"
fullname=werft
kind_suite lost
PORT=13080
auth="$STATE_DIR/auth"
mkdir -p "$STATE_DIR"
cat >"$STATE_DIR/extra.yaml" <<'EOF'
config:
  checkpoints:
    objectsLost: refuse
worker:
  memoryMb: 1024
  memoryRequestMb: 384
  cpus: 0.25
  ephemeralStorageMb: 256
EOF
EXTRA_VALUES="$STATE_DIR/extra.yaml" "$here/up.sh" || exit 1

forward=""
fwd() {
  [ -z "$forward" ] || kill "$forward" 2>/dev/null
  k port-forward "svc/$fullname-api" "$PORT:3000" >"$STATE_DIR/pf.log" 2>&1 &
  forward=$!
  for _ in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$PORT/healthz" && return; sleep 1; done
  echo "NOTE port-forward did not answer"
}
fwd
. "$here/release-key.sh"
kind_release_key "http://127.0.0.1:$PORT" "$auth" || exit 1

api() { # method path [body]: as the owner; prints "<code> <body>"
  curl -sS --max-time 20 -o "$STATE_DIR/body" -w '%{http_code}' -X "$1" "http://127.0.0.1:$PORT$2" \
    -H @"$auth.approve" -H "Idempotency-Key: $(openssl rand -hex 16)" \
    ${3:+-H 'Content-Type: application/json' -d "$3"}
  printf ' %s\n' "$(cat "$STATE_DIR/body")"
}
get() { curl -sS --max-time 20 "http://127.0.0.1:$PORT$1" -H @"$auth"; }
post() { curl -sS --max-time 20 "http://127.0.0.1:$PORT$1" -H @"$auth" -H 'Content-Type: application/json' -H "Idempotency-Key: $(openssl rand -hex 16)" -d "$2"; }
spec() { # id final [delayMs] [write-path]
  jq -nc --arg id "$1" --argjson d "${2:-0}" --arg w "${3:-}" \
    '"GATE-SPEC " + ({id: $id, final: ($id + " done"), finalDelayMs: $d,
      steps: (if $w == "" then [] else [{tool: "Write", input: {file_path: $w, content: "x\n"}}] end)} | tojson)' -r
}
create() { # message
  local out
  out="$(post /v1/sessions "$(jq -nc --arg m "$1" --arg r "$KIND_AGENT_ID" '{agent_id: $r, repository_id: "sample-app", message: $m}')")"
  jq -r '.session_id // empty' <<<"$out"
  jq -e .session_id <<<"$out" >/dev/null 2>&1 || echo "NOTE create: $out" >&2
}
say() { post "/v1/sessions/$1/messages" "$(jq -nc --arg m "$2" '{message: $m}')" | jq -c '{turn_id, status, error}'; }
wait_turn() { # sid n
  local s=""
  for _ in $(seq 1 240); do
    s="$(get "/v1/sessions/$1/turns/$2" | jq -r '.status // empty')"
    case "$s" in completed | failed | cancelled | interrupted | outcome_unknown) break ;; esac
    sleep 1
  done
  echo "turn $2 of $1: $s"
}
rev() { get "/v1/sessions/$1" | jq .revision; }

psqlq() { k exec -i deploy/postgres -- psql -U postgres -d sessions -v ON_ERROR_STOP=1 -qAt; }
state() {
  echo "-- sessions: name|status|admission|checkpoint_rev|reset_rev|uncollected/all checkpoints"
  local name sid
  for name in "${names[@]}"; do
    sid="${S[$name]}"
    printf '%s|%s|%s\n' "$name" "$sid" "$(psqlq <<SQL
SELECT concat_ws('|', status, admission_state, checkpoint_revision, coalesce(context_reset_checkpoint_revision::text,'-'),
  (SELECT count(*) FILTER (WHERE collected_at IS NULL) || '/' || count(*) FROM checkpoints c WHERE c.session_id = s.id))
FROM sessions s WHERE id = '$sid'
SQL
)"
  done
}
dump() { # file: every public table as count and digest
  psqlq >"$1" <<'SQL'
SELECT format('SELECT %L, count(*), md5(coalesce(string_agg(t::text, chr(10) ORDER BY t::text), %L)) FROM %I t', tablename, '', tablename)
FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename \gexec
SQL
}
changed() {
  echo "-- tables that differ ($1): table|rows|digest before/after"
  diff "$2" "$3" | grep '^[<>]' || echo "(none of $(wc -l <"$2") tables)"
}

s3() { k exec -i deploy/localstack -- awslocal "$@"; }
versions() {
  s3 s3api list-object-versions --bucket claude-sessions --output json |
    jq -r '"versions=\((.Versions // [])|length) delete_markers=\((.DeleteMarkers // [])|length) prefixes=\([(.Versions // [])[].Key | split("/")[0]] | group_by(.) | map("\(.[0]):\(length)"))"' 2>/dev/null ||
    echo "versions=0 (no listing output)"
}
wipe_bucket() { # a new, empty bucket of the same name with the same protection
  k delete pod -l app=localstack --wait=true >/dev/null
  k rollout status deploy/localstack --timeout=300s
  versions
}
api_pods() { k get pods -l app.kubernetes.io/component=api --no-headers 2>&1; }

doc="$root/apps/docs/content/docs/run-server/self-hosting/prepare-storage.mdx"
mapfile -t lines < <(awk '/\[#비워진-bucket\]/{s=1} s && /^```bash/{b=1;next} b && /^```/{exit} b' "$doc")
printf 'doc line: %s\n' "${lines[@]}"
bad=0
check() {
  echo "CHECK $1: $2 ($3)"
  [ "$2" = "$3" ] || bad=$((bad + 1))
}
said="" code=""
run_line() {
  echo "\$ $1"
  said="$(bash -c "$1" 2>&1)"
  code=$?
  cut -c1-700 <<<"$said"
  echo "[exit $code]"
}
replicas=""
# lost-both: the api and the scheduler down together, and up again together.
if [ "$SCENE" = lost-both ]; then
  lines[0]='kubectl -n werft get deploy werft-api werft-scheduler'
  lines[1]='kubectl -n werft scale deploy/werft-api deploy/werft-scheduler --replicas=0'
  lines[2]="kubectl -n werft get pods -l 'app.kubernetes.io/component in (api,scheduler)'"
  lines[6]="kubectl -n werft scale deploy/werft-api --replicas=<api-replicas> && kubectl -n werft scale deploy/werft-scheduler --replicas=$(k get deploy "$fullname-scheduler" -o jsonpath='{.spec.replicas}')"
  printf 'line tried: %s\n' "${lines[@]}"
fi
down() {
  replicas="$(k get deploy "$fullname-api" -o jsonpath='{.spec.replicas}')"
  run_line "${lines[0]}"
  run_line "${lines[1]}"
  for _ in $(seq 1 60); do
    run_line "${lines[2]}" >/dev/null
    grep -q 'No resources found' <<<"$said" && break
    sleep 2
  done
  echo "api pods: $said"
  run_line "${lines[3]}"
}
up() {
  run_line "${lines[6]//<api-replicas>/$replicas}"
  if k rollout status "deploy/$fullname-api" --timeout=180s; then fwd; else api_start_message; fi
}
api_start_message() {
  k get pods -l app.kubernetes.io/component=api
  local p
  for p in $(k get pods -l app.kubernetes.io/component=api -o name); do
    echo "-- $p log (errors)"
    { k logs "$p" -c api --tail=40; k logs "$p" -c api --previous --tail=40; } 2>/dev/null |
      grep -iE 'error|refus|bucket|checkpoint' | cut -c1-900 | head -4
  done
}
restart_api() { # kills the api pods and says how the new ones do
  k delete pod -l app.kubernetes.io/component=api --wait=true >/dev/null
  if k rollout status "deploy/$fullname-api" --timeout=90s; then echo "api: STARTED"; fwd; else echo "api: NOT STARTING"; api_start_message; fi
}
healthy() {
  for d in api egress-proxy reconciler scheduler slack conversation-runtime; do
    k rollout status "deploy/$fullname-$d" --timeout=240s 2>&1 | tail -1
  done
  k get pods -o custom-columns='NAME:.metadata.name,READY:.status.containerStatuses[*].ready,RESTARTS:.status.containerStatuses[*].restartCount' | grep "^$fullname"
}
workers() {
  local ns; ns="$(kind_worker_namespace)"
  kubectl -n "$ns" get pods -l app.kubernetes.io/component=worker -L werft.session-id --no-headers 2>&1
}
worker_of() {
  local ns; ns="$(kind_worker_namespace)"
  kubectl -n "$ns" get pods -l "werft.session-id=$1" -o name
}

declare -A S
names=()
add() { names+=("$1"); S[$1]="$2"; echo "session $1 = $2"; }

. "$here/lost-scenes.sh"
