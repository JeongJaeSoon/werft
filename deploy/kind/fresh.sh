#!/usr/bin/env bash
# A packaged chart (CHART_PACKAGE) on an empty cluster: every role healthy, no
# restart, the first sign-in and two turns.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
NAMESPACE="${NAMESPACE:-werft}"
RELEASE="${RELEASE:-werft}"
CLUSTER_NAME="${CLUSTER_NAME:-k8s-fresh}"
: "${CHART_PACKAGE:?}" "${STATE_DIR:?}" "${WANT_CONTROL_HOST:?}" "${WANT_EGRESS_PROXY:?}" "${WANT_WORKER:?}" "${WANT_CHART_SHA256:?}"
export NAMESPACE RELEASE CLUSTER_NAME STATE_DIR CHART_PACKAGE
export KUBECONFIG="${STATE_DIR}/kubeconfig"
# shellcheck source=lib.sh
. "$here/lib.sh"
# shellcheck source=release-key.sh
. "$here/release-key.sh"
kind_suite k8s-fresh
fullname="$(kind_fullname)"
port=13100
bad=0
check() {
  echo "CHECK $1: $2 ($3)"
  [ "$2" = "$3" ] || bad=$((bad + 1))
}
roles="api slack scheduler reconciler conversation-runtime egress-proxy"
pods() { k get pods -l "app.kubernetes.io/component in (${roles// /,})" -o json; }
sql() { k exec deploy/postgres -- psql -U postgres -d sessions -Atc "$1" </dev/null; }

step install
check "chart sha256" "$(sha256sum "$CHART_PACKAGE" | cut -d' ' -f1)" "$WANT_CHART_SHA256"
KIND_MODEL=fake "$here/up.sh"
k rollout status "deploy/${fullname}-conversation-runtime" --timeout=600s
pass

step "every role"
umask 077
kubectl -n "$NAMESPACE" port-forward --address 127.0.0.1 "svc/${fullname}-api" "${port}:3000" >"$STATE_DIR/fresh-forward.log" 2>&1 &
forward=$!
auth="$STATE_DIR/fresh-auth"
trap 'kill "$forward" 2>/dev/null || true; rm -f "$auth" "$auth.approve"' EXIT
sleep 4
for role in $roles; do
  wanted="$WANT_CONTROL_HOST"
  case "$role" in egress-proxy) wanted="$WANT_EGRESS_PROXY" ;; conversation-runtime) wanted="$WANT_WORKER" ;; esac
  check "running image, ${role}" "$(pods | jq -r --arg r "$role" '[.items[] | select(.metadata.deletionTimestamp == null and .metadata.labels["app.kubernetes.io/component"] == $r) | .status.containerStatuses[].imageID | sub(".*@"; "")] | unique | join(",")')" "$wanted"
done
check "workers the scheduler starts" "$(k get deploy "${fullname}-scheduler" -o json | jq -r '.spec.template.spec.containers[0].env[] | select(.name == "WORKER_IMAGES") | .value | fromjson | map(.image | sub(".*@"; "")) | join(",")')" "$WANT_WORKER"
check "applied migrations, as the files" "$(sql 'select count(*) from drizzle.__drizzle_migrations')" "$(find "$root/packages/db/migrations" -name '*.sql' | wc -l | tr -d ' ')"
pass

step "the first sign-in"
kind_release_key "http://127.0.0.1:${port}" "$auth"
check "the first person's role" "$(kind_console "$port" GET /v1/auth/me | jq -r .principal.role)" owner
check "a wrong password" "$(curl -sS -o /dev/null -w '%{http_code}' -H 'X-Requested-With: werft-web' -H 'Content-Type: application/json' -H "Idempotency-Key: $(openssl rand -hex 16)" \
  -d "$(jq -nc --arg e "$E2E_OWNER_EMAIL" --arg p "$(openssl rand -hex 16)" '{email: $e, password: $p}')" "http://127.0.0.1:${port}/v1/auth/login")" 401
pass

step "a session's two turns"
get() { curl -sS --fail-with-body "http://127.0.0.1:${port}$1" -H @"$auth"; }
post() {
  curl -sS --fail-with-body "http://127.0.0.1:${port}$1" -H @"$auth" -H 'Content-Type: application/json' \
    -H "Idempotency-Key: $(openssl rand -hex 16)" -d "$2"
}
turn() {
  local status="" _
  for _ in $(seq 1 300); do
    status="$(get "/v1/sessions/${sid}/turns/$1" 2>/dev/null | jq -r .status || true)"
    case "$status" in completed | failed | interrupted | cancelled | outcome_unknown) break ;; esac
    sleep 1
  done
  check "turn $1" "$status" completed
}
sid="$(post /v1/sessions "$(jq -nc --arg a "$KIND_AGENT_ID" '{agent_id: $a, repository_id: "sample-app", message: ("GATE-SPEC " + ({id: "fresh-1", steps: [], final: "fresh first answer"} | tojson))}')" | jq -r .session_id)"
turn 1
post "/v1/sessions/${sid}/messages" "$(jq -nc --arg p "$(printf 'fresh first answer' | base64 | tr -d '\n')" '{message: ("GATE-SPEC " + ({id: "fresh-2", steps: [], final: "fresh second answer", probe: $p} | tojson))}')" >/dev/null
turn 2
curl -sSN --max-time 6 "http://127.0.0.1:${port}/v1/sessions/${sid}/events" -H @"$auth" 2>/dev/null >"$STATE_DIR/fresh-events" || true
check "the second turn knows the first" "$(grep -qF 'fresh second answer [probe:found]' "$STATE_DIR/fresh-events" && echo yes || echo no)" yes
pass

step "after two minutes"
sleep 120
pods | jq -r '.items[] | "\(.metadata.name) ready=\([.status.containerStatuses[]?.ready] | all) restarts=\([.status.containerStatuses[]?.restartCount] | add)"'
check "Pods not ready or restarted" "$(pods | jq '[.items[] | select(.metadata.deletionTimestamp == null) | .status.containerStatuses[]? | select((.ready | not) or .restartCount > 0)] | length')" 0
k logs deploy/postgres >"$STATE_DIR/fresh-postgres.log"
check "postgres ERROR, FATAL, PANIC lines" "$(grep -cE '(ERROR|FATAL|PANIC):  ' "$STATE_DIR/fresh-postgres.log" || true)" 0
grep -oE '(ERROR|FATAL|PANIC):  .*' "$STATE_DIR/fresh-postgres.log" | cut -c1-240 | sort | uniq -c || true
check "postgres recovery lines" "$(grep -cE 'terminated by signal|all server processes terminated|recovery mode' "$STATE_DIR/fresh-postgres.log" || true)" 0
for role in $roles; do
  k logs "deploy/${fullname}-${role}" --all-containers 2>/dev/null | jq -rR --arg r "$role" 'fromjson? | select(.level == "error") | "\($r) error: \(.event // .message // .msg)"' | sort | uniq -c
done
[ "$bad" = 0 ] || fail "${bad} checks did not hold"
pass
