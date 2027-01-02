#!/usr/bin/env bash
# helm upgrade and helm rollback while sessions are alive, on kind. A session
# waiting for an approval and a paused one (it holds a checkpoint, no worker)
# are created on the installed release, carried through an upgrade and then a
# rollback, and must come out the other side as they went in.
#
#   deploy/kind/upgrade.sh         run all of it; delete the cluster and
#                                  registry at the end if this run created them
#   deploy/kind/upgrade.sh down    delete them (up.sh down)
#
# Settings, besides up.sh's (REGISTRY_PORT, the CI mirror):
#   CLUSTER_NAME         default werft-upgrade
#   KEEP_CLUSTER=1       leave the cluster up for a look afterwards
#   REUSE_CLUSTER=1      run on a cluster of that name that already exists
#                        (refused otherwise; such a cluster is never deleted)
#   UPGRADE_API_PORT     local end of the api forward (13090)
#   UPGRADE_EXTRA_ARGS   more arguments for the helm upgrade of step 3, to
#                        check that the assertions can fail, for example
#                        '--set scheduler.enabled=false'
#   FROM_RELEASE         a release tag (vX.Y.Z): install that release's
#                        published chart and images instead, then upgrade to
#                        this checkout by the docs' procedure (egress proxy,
#                        control plane, then the worker list; the Kubernetes
#                        upgrade page of the docs site). Both sessions come
#                        through, with as many session and checkpoint rows,
#                        and run on. It ends with a helm rollback to the
#                        release, which must answer on the upgraded database.
#                        Where the two run other engine builds, this checkout's
#                        package names the release's as a release does, and
#                        after the rollback a session this checkout sealed waits
#                        in recovery_required while one the release sealed runs.
#                        Where a migration the release lacks says the servers
#                        stop first (tests/compat/upgrade-order.ts), they are
#                        scaled to none before the control plane's upgrade, with
#                        the DM turns done and the waiting session paused, which
#                        waits again after it, and the guide's SQL runs before
#                        the rollback.
#                        The other rollback and the list steps need one
#                        release on both sides and run only without it.
#                        Web DM turns are sent all through the upgrade and a
#                        restart of the egress proxies after it; each sent
#                        while the runtimes or those proxies are replaced must
#                        be answered once. No agent's public package downloads
#                        change, and a new agent starts with them off until an
#                        owner turns the default on. Model calls of an old day
#                        move to the bucket after the upgrade, and read the
#                        same before, after and back on the release. Sessions
#                        are started all through the control plane's upgrade
#                        and the rollback, and each runs once. A release
#                        before v0.11.0 must be refused by name instead, and
#                        runs on.
#   UPGRADE_EVIDENCE_DIR
#                        where FROM_RELEASE leaves the DM turns and the logs of
#                        the api, slack, runtime and egress proxy Pods, if
#                        given, also when the run fails. Every run leaves there
#                        the logs of Postgres, the workers, the scheduler and
#                        the reconciler, how each worker ended, the CPU
#                        pressure and where the sessions stood at the end
#   UPGRADE_RUNTIME_REPLICAS
#                        conversation runtimes that upgrade ends on (2); 1 has
#                        a gap while the one is replaced
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
export CLUSTER_NAME="${CLUSTER_NAME:-werft-upgrade}"
export KIND_MODEL=fake
# The teardown deletes the cluster this run installed on.
if [ "${CLUSTER_PROVIDER:-kind}" != kind ]; then
  echo "upgrade.sh runs on kind only, not CLUSTER_PROVIDER=${CLUSTER_PROVIDER}" >&2
  exit 1
fi
export CLUSTER_PROVIDER=kind
export NAMESPACE="${NAMESPACE:-werft}"
export RELEASE="${RELEASE:-werft}"
if ! [[ "$NAMESPACE" =~ ^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$ ]]; then
  echo "NAMESPACE must be a Kubernetes namespace name, not '${NAMESPACE}'" >&2
  exit 1
fi
export STATE_DIR="${STATE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/werft/kind/${CLUSTER_NAME}}"
export KUBECONFIG="${STATE_DIR}/kubeconfig"
API_PORT="${UPGRADE_API_PORT:-13090}"

if [ "${1:-}" = down ]; then
  exec "$here/up.sh" down
fi
FROM_RELEASE="${FROM_RELEASE:-}"
if [ -n "$FROM_RELEASE" ] && ! [[ "$FROM_RELEASE" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "FROM_RELEASE must be a release tag vX.Y.Z, not '${FROM_RELEASE}'" >&2
  exit 1
fi
RUNTIME_REPLICAS="${UPGRADE_RUNTIME_REPLICAS:-2}"
if ! [[ "$RUNTIME_REPLICAS" =~ ^[1-9]$ ]]; then
  echo "UPGRADE_RUNTIME_REPLICAS must be 1 to 9, not '${RUNTIME_REPLICAS}'" >&2
  exit 1
fi

# shellcheck source=lib.sh
. "$here/lib.sh"
kind_suite k8s-upgrade
fullname="$(kind_fullname)"
kind_claim_cluster

forward_pid=""
follow_pids=""
traffic_pid=""
traffic_pids=""
record_pid=""
auth="$STATE_DIR/upgrade-auth-header"
work="$STATE_DIR/upgrade-work"
# follow_logs <tag> <component>...: keeps what those components' Pods log from
# here on. A rollout deletes its old Pods and their logs with them, and what
# an old api Pod answered while it shut down is what a failure after the
# rollout needs.
follow_logs() {
  local tag="$1" component
  shift
  for component in "$@"; do
    # kubectl itself, as in open_api: the pid is the one to end.
    kubectl -n "$NAMESPACE" logs --follow --prefix --all-containers --since=1s \
      --max-log-requests=10 -l "app.kubernetes.io/component=${component}" \
      >"$work/followed-${component}-${tag}.log" 2>&1 &
    follow_pids="${follow_pids} $!"
  done
}
# Request lines of a healthy Pod would bury the few that matter.
show_followed() {
  local followed
  for followed in "$work"/followed-*.log; do
    [ -f "$followed" ] || continue
    echo "-- ${followed##*/}: warnings, errors, 5xx and shutdown lines"
    grep -E '"level":"(warn|error)"|server_error|Shutdown|Stopped accepting|drained|Connections closed' \
      "$followed" | tail -n 150 || true
  done
}
# record_log <pod>: its log across container restarts, until it is gone.
record_log() {
  trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
  trap 'exit 0' TERM
  while k get "$1" >/dev/null 2>&1; do
    kubectl -n "$NAMESPACE" logs --timestamps -f "$1" >>"$work/pod-${1#pod/}.log" 2>/dev/null &
    wait $! || true
    sleep 1
  done
}
# What tells why a worker went, or the database: a Pod's log and exit code go
# with it, so they are kept from the start on.
record() {
  local pod seen=" "
  trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
  trap 'exit 0' TERM
  kubectl -n "$NAMESPACE" get pods -w -l werft.session-id -o json 2>/dev/null |
    jq -c --unbuffered '{at: (now | todate), name: .metadata.name, deleted: .metadata.deletionTimestamp, phase: .status.phase, reason: .status.reason, state: [.status.containerStatuses[]?.state]}' \
      >"$work/pod-worker-states.log" &
  while :; do
    [ ! -r /proc/pressure/cpu ] ||
      echo "$(date -u +%T) $(head -n 1 /proc/pressure/cpu)" >>"$work/pod-cpu-pressure.log"
    for pod in $(k get pods -l app=postgres -o name 2>/dev/null) \
      $(k get pods -l 'app.kubernetes.io/component in (scheduler,reconciler)' -o name 2>/dev/null) \
      $(k get pods -l werft.session-id -o name 2>/dev/null); do
      case "$seen" in *" $pod "*) continue ;; esac
      seen="${seen}${pod} "
      record_log "$pod" &
    done
    sleep 2
  done
}
# Where every session stands, without what it says.
session_rows() {
  local q
  for q in \
    "select 'session', id, status, admission_state, pause_reason, execution_id, checkpoint_pending_reason from sessions" \
    "select 'turn', session_id, sequence, status, terminal_reason, started_at, ended_at from turns" \
    "select 'attempt', session_id, id, state, end_reason, started_at, last_heartbeat_at, lease_expires_at, ended_at from attempts" \
    "select 'execution', session_id, id, desired_state, observed_state, observed_at from executions" \
    "select 'launch', execution_id, slot_released_at, drain_requested_at, handover_requested_at, replacement_reason from worker_launches" \
    "select 'request', session_id, request_id, created_at, park_at, parked_at, expires_at, answered_at, resolved_at, settled_at, settled_outcome, settled_reason from pending_requests" \
    "select 'control', session_id, kind, issued_at, settled_at from control_intents"; do
    k exec deploy/postgres -- psql -U postgres -d sessions -Atc "$q" 2>&1 || true
  done
}
# Whether the database ran through: a pass over a recovery says little, and a
# failure after one is not the chart's.
postgres_stayed_up() {
  local log="$work/postgres-all.log"
  cat "$work"/pod-postgres-*.log >"$log" 2>/dev/null || true
  if ! grep -q 'database system is ready to accept connections' "$log"; then
    echo "postgres: no log to tell a recovery by" >&2
    return 1
  fi
  if grep -qE 'terminating any other active server processes|automatic recovery in progress|in recovery mode' "$log"; then
    echo "postgres: went into recovery" >&2
    grep -E 'was terminated by signal|exited with exit code|automatic recovery in progress' "$log" | cut -c1-300 | tail -n 10 >&2 || true
    return 1
  fi
  echo "postgres: no recovery in its log"
}
finish() {
  local status=$?
  local pid
  if [ -d "$work" ] && [ -f "$KUBECONFIG" ]; then
    session_rows >"$work/pod-session-rows.log"
    k logs --timestamps deploy/postgres >"$work/pod-postgres-at-the-end.log" 2>&1 || true
    if ! postgres_stayed_up && [ "$status" = 0 ]; then
      echo "FAIL k8s-upgrade: every step passed, but the database did not run through" >&2
      status=1
    fi
  fi
  [ -z "$forward_pid" ] || kill "$forward_pid" 2>/dev/null || true
  for pid in $follow_pids $traffic_pid $traffic_pids $record_pid; do kill "$pid" 2>/dev/null || true; done
  rm -f "$auth" "$auth.approve"
  if [ -n "${UPGRADE_EVIDENCE_DIR:-}" ]; then
    mkdir -p "$UPGRADE_EVIDENCE_DIR" &&
      cp "$work"/dm-* "$work"/pod-*.log "$UPGRADE_EVIDENCE_DIR"/ 2>/dev/null || true
  fi
  if [ "$status" != 0 ] && [ -f "$KUBECONFIG" ]; then
    echo "== k8s-upgrade: state after the failure" >&2
    helm history "$RELEASE" --namespace "$NAMESPACE" >&2 || true
    k get deploy,pods,jobs -o wide >&2 || true
    echo "-- events" >&2
    k get events --sort-by=.lastTimestamp >&2 || true
    for app in scheduler api; do
      echo "-- logs ${app}" >&2
      k logs "deploy/${fullname}-${app}" --tail=100 --all-containers >&2 || true
    done
    for job in upgrade-check migrate; do
      echo "-- logs ${job}" >&2
      k logs "job/${fullname}-${job}" --tail=60 >&2 || true
    done
    show_followed >&2
  fi
  if [ -n "$created" ] && [ "${KEEP_CLUSTER:-}" != 1 ]; then
    "$here/up.sh" down || true
  fi
  exit "$status"
}
trap finish EXIT

# up.sh with the fake model, as an install from before worker.namespace: its
# scheduler names no worker namespace and launches workers in the release
# namespace. Every upgrade below leaves worker.namespace unset and must keep
# them there.
step install
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"
rm -rf "${work:?}"
mkdir -p "$work"
printf 'worker:\n  namespace:\n    name: %s\n' "$NAMESPACE" >"$work/legacy-values.yaml"
if [ -n "$FROM_RELEASE" ]; then
  # A release with one runtime alone reads no replicas. Two runtimes and two
  # workers do not fit a runner-sized node at the runtime's default request;
  # its limit, which sets how many turns it runs, stays. Two workers of a whole
  # CPU leave none for a hook or a surge Pod, and start_sessions always has the
  # next worker waiting for what gets free.
  printf '  cpus: 0.75\nconversationRuntime:\n  replicas: %s\n  resources:\n    requests:\n      memory: 1Gi\n' \
    "$RUNTIME_REPLICAS" >>"$work/legacy-values.yaml"
  helm pull oci://ghcr.io/jeongjaesoon/werft --version "${FROM_RELEASE#v}" --destination "$work"
  export CHART_PACKAGE="$work/werft-${FROM_RELEASE#v}.tgz"
fi
EXTRA_VALUES="$work/legacy-values.yaml" "$here/up.sh"
record &
record_pid=$!
echo "kind: $(kind version)"
k set env "deploy/${fullname}-scheduler" EXECUTION_K8S_NAMESPACE-
k rollout status "deploy/${fullname}-scheduler" --timeout=600s
helm get values "$RELEASE" --namespace "$NAMESPACE" -o json |
  jq 'del(.worker.namespace)' >"$work/release-values.json"
# A reused cluster may not start at revision 1; the rollback target is this one.
base="$(helm status "$RELEASE" --namespace "$NAMESPACE" -o json | jq .version)"
pass

{ set +x; } 2>/dev/null
umask 077
# shellcheck source=release-key.sh
. "$here/release-key.sh"
# Through the Service, and again after each rollout: a forward to a Pod ends
# with that Pod.
open_api() {
  # Wait for the old one, or it still holds the port when the new one binds.
  if [ -n "$forward_pid" ]; then
    kill "$forward_pid" 2>/dev/null || true
    wait "$forward_pid" 2>/dev/null || true
  fi
  # kubectl itself, not the k function: backgrounding a function forks a
  # subshell, and killing that leaves kubectl holding the port.
  kubectl -n "$NAMESPACE" port-forward --address 127.0.0.1 "svc/${fullname}-api" "${API_PORT}:3000" >"$work/forward.log" 2>&1 &
  forward_pid=$!
  local _
  for _ in $(seq 1 60); do
    kill -0 "$forward_pid" 2>/dev/null || fail "port-forward exited; set UPGRADE_API_PORT"
    grep -q "Forwarding from" "$work/forward.log" &&
      curl -s -o /dev/null --fail "http://127.0.0.1:${API_PORT}/readyz" && return
    sleep 1
  done
  fail "the api never answered /readyz through the Service"
}
get() { curl -sS --fail-with-body "http://127.0.0.1:${API_PORT}$1" -H @"$auth"; }
# An answer goes as the first owner signed in: no key answers it.
post() {
  local header="$auth"
  case "$1" in */answers) header="${auth}.approve" ;; esac
  curl -sS --fail-with-body "http://127.0.0.1:${API_PORT}$1" -H @"$header" -H 'Content-Type: application/json' \
    -H "Idempotency-Key: $(openssl rand -hex 16)" -d "$2"
}
console() { kind_console "${console_port:-$API_PORT}" "$@"; }
# Each agent and whether its sessions download public packages.
agent_packages() { console GET /v1/agents | jq -cS '[.items[] | {(.slug): .packages_enabled}] | add'; }
open_api
# Every session runs an agent release: the first owner releases the checks'
# agent and its key, in a 0600 header file, starts the sessions.
kind_release_key "http://127.0.0.1:${API_PORT}" "$auth" || fail "the checks' agent was not released"
if [ -z "$FROM_RELEASE" ]; then
  step "a new installation's agents download public packages"
  packages="$(agent_packages)"
  echo "agents: ${packages}"
  jq -e 'length > 0 and all(.[]; . == true)' <<<"$packages" >/dev/null || fail "an agent of a new installation starts with downloads off"
  pass
fi
# Product timers the scenes outlast, each with its default and the longest a
# scene spends under it, hooks included (S1 and S3 wait on a permission
# across upgrades, S4 idles across one; the isolation-check hook adds about
# 37 s to each upgrade):
#   pending_request_park_after_sec 300: S1 waits up to 240 s, S3 up to 440 s.
#     The request is to stay on its worker, so park no sooner than the
#     request's own pending_request_ttl_sec (1800): such a request never
#     parks, and expires after 30 minutes instead.
#   worker_idle_sec 120: S4 idles up to 150 s before its second turn, in the
#     worker the upgrade is to carry. Fixed when a worker starts, so saved
#     before any scene launches one.
# No scene waits for a park or an idle end; each frees a worker by pausing.
# The rest (lease 30 s, pending_request_ttl_sec 1800, the hour a turn runs,
# turn_stall_after_sec 1800) are longer than any scene or not stretched by
# a hook.
sed -n 's/^Cookie: //p' "${auth}.approve" |
  bun run "$root/scripts/lib/execution-settings.ts" "http://127.0.0.1:${API_PORT}" \
    '{"pending_request_park_after_sec":1800,"worker_idle_sec":1800}' >/dev/null ||
  fail "the scenes' execution settings were not saved"
# Another api replica, and the scheduler, read a save within 10 s
# (CATALOG_REFRESH_MS).
sleep 11

wait_turn() {
  local sid="$1" turn="$2" status="" _
  for _ in $(seq 1 300); do
    status="$(get "/v1/sessions/${sid}/turns/${turn}" 2>/dev/null | jq -r .status || true)"
    case "$status" in completed) return 0 ;; failed | interrupted | cancelled | outcome_unknown) break ;; esac
    sleep 1
  done
  fail "turn ${turn} of ${sid} ended ${status:-nowhere}, not completed"
}
# wait_for <what> <jq filter on the session> <sid>: the session body matches.
wait_session() {
  local what="$1" filter="$2" sid="$3" _
  for _ in $(seq 1 120); do
    get "/v1/sessions/${sid}" 2>/dev/null | jq -e "$filter" >/dev/null && return 0
    sleep 1
  done
  fail "${sid}: ${what} never held ($(get "/v1/sessions/${sid}" | jq -c '{status, admission_state}'))"
}
# parks_late <sid>: its pending request does not park while the upgrades run.
parks_late() {
  get "/v1/sessions/$1/pending-requests" |
    jq -e '.items[0].park_at | . == null or ((sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601) - now > 1200)' >/dev/null ||
    fail "$1's request parks before the upgrades are done"
}
# The event ids of a session as the stream gives them from the start.
event_ids() {
  curl -sSN --max-time 6 "http://127.0.0.1:${API_PORT}/v1/sessions/$1/events" -H @"$auth" 2>/dev/null |
    sed -n 's/^id: *//p' || true
}
# prefix_kept <name> <ids before file>: the ids read now begin with those.
prefix_kept() {
  local name="$1" before="$2" count
  event_ids "$name" >"$work/ids-now-${name}"
  count="$(wc -l <"$before" | tr -d ' ')"
  # An empty list (a failed read) would match anything.
  [ "$count" -ge 3 ] || fail "${name}: only ${count} events were read before, too few to compare"
  head -n "$count" "$work/ids-now-${name}" | cmp -s - "$before" ||
    fail "${name}: the first ${count} events are not the ones it had before"
  [ -z "$(sort "$work/ids-now-${name}" | uniq -d)" ] || fail "${name}: an event id appears twice"
  echo "${name}: first ${count} events kept, $(wc -l <"$work/ids-now-${name}" | tr -d ' ') now"
}
worker_pods() { k get pods -l "werft.session-id=$1" -o name | sort; }
# What the Pods ask of the node against what it has: whether the next one
# schedules, and how close a release is to the point where it would not.
node_room() {
  echo "node requests, $1 (allocatable $(kubectl get nodes -o jsonpath='{.items[0].status.allocatable.memory}')):"
  kubectl describe nodes | grep -E '^ +(cpu|memory) +[0-9]+[^ ]* +\('
}
settle_receipt() {
  local receipt="$1" what="$2" status="" _
  for _ in $(seq 1 120); do
    status="$(get "/v1/receipts/${receipt}" | jq -r .status)"
    [ "$status" = succeeded ] && return 0
    [ "$status" != failed ] || break
    sleep 1
  done
  fail "${what} receipt ended ${status}"
}
# pause_session <id>: paused, and its worker Pod gone.
pause_session() {
  local paused _
  paused="$(post "/v1/sessions/$1/pause" "$(jq -nc --argjson r "$(get "/v1/sessions/$1" | jq .revision)" '{expected_revision: $r, reason: "upgrade test"}')")"
  settle_receipt "$(echo "$paused" | jq -r .receipt_id)" pause
  wait_session "paused" '.admission_state == "paused"' "$1"
  for _ in $(seq 1 60); do
    [ -z "$(worker_pods "$1")" ] && return
    sleep 1
  done
  fail "$1 is paused and still has a worker Pod"
}

# S1 waits for an approval (its worker stays); S2 finishes turn 1 and is paused
# (checkpoint committed, no worker).
step sessions
new_session() {
  local spec="$1"
  post /v1/sessions "$(jq -nc --arg m "GATE-SPEC ${spec}" --arg r "$KIND_AGENT_ID" '{agent_id: $r, repository_id: "sample-app", message: $m}')" |
    jq -r .session_id
}
s1="$(new_session '{"id":"upgrade-wait","final":"approved turn done","steps":[{"tool":"Write","input":{"file_path":".kube/up.txt","content":"upgrade\n"}}]}')"
s2="$(new_session '{"id":"upgrade-paused","steps":[],"final":"turn one done"}')"
echo "S1 ${s1} waits for an approval; S2 ${s2} gets paused"
wait_session "waiting for input" '.status == "needs_input"' "$s1"
request_before="$(get "/v1/sessions/${s1}/pending-requests" | jq -r '.items[0].request_id')"
[ -n "$request_before" ] && [ "$request_before" != null ] || fail "S1 has no pending request"
parks_late "$s1"
worker_before="$(worker_pods "$s1")"
[ "$(echo "$worker_before" | grep -c .)" = 1 ] || fail "S1 does not have exactly one worker Pod: ${worker_before}"
echo "S1 waits on ${request_before} in ${worker_before}"
wait_turn "$s2" 1
node_room "two workers, installed release"
revision="$(get "/v1/sessions/${s2}" | jq .revision)"
paused="$(post "/v1/sessions/${s2}/pause" "$(jq -nc --argjson r "$revision" '{expected_revision: $r, reason: "upgrade test"}')")"
settle_receipt "$(echo "$paused" | jq -r .receipt_id)" pause
wait_session "paused" '.admission_state == "paused"' "$s2"
checkpoint_before="$(get "/v1/sessions/${s2}" | jq '.durability.checkpoint_revision')"
get "/v1/sessions/${s2}" | jq -e '.durability.checkpoint_committed_at != null and .durability.checkpoint_revision != null' >/dev/null ||
  fail "S2 paused with no committed checkpoint"
[ -z "$(worker_pods "$s2")" ] || fail "S2 is paused and still has a worker Pod"
echo "S2 paused at checkpoint revision ${checkpoint_before}"
event_ids "$s1" >"$work/ids-s1-before"
event_ids "$s2" >"$work/ids-s2-before"
echo "events before: S1 $(wc -l <"$work/ids-s1-before" | tr -d ' '), S2 $(wc -l <"$work/ids-s2-before" | tr -d ' ')"
pass

# The rolled Deployments are told apart by this variable, which no chart
# default sets; rollback must take it away again.
marker() { k get "deploy/${fullname}-$1" -o json | jq -r '[.spec.template.spec.containers[0].env[]? | select(.name == "WERFT_UPGRADE_TEST") | .value] | first // "unset"'; }
# Pod names of the components that roll, one file per component.
snapshot_pods() {
  local tag="$1" component
  for component in api scheduler reconciler; do
    k get pods -l "app.kubernetes.io/component=${component}" -o name | sort >"$work/pods-${component}-${tag}"
  done
}
rollout() {
  local component
  for component in api egress-proxy reconciler scheduler; do
    k rollout status "deploy/${fullname}-${component}" --timeout=600s
  done
}
epoch() { jq -r "$2 | fromdateiso8601" <<<"$1"; }
image_repo="localhost:${REGISTRY_PORT:-5001}/werft"
# deployed_values <file>: the values of the deployed revision, as the docs read them.
deployed_values() {
  local revision
  revision="$(helm history "$RELEASE" --namespace "$NAMESPACE" -o json | jq '[.[] | select(.status == "deployed")] | last.revision')"
  helm get values "$RELEASE" --namespace "$NAMESPACE" --all --revision "$revision" -o json >"$1"
}
env_of() { k get "deploy/${fullname}-$1" -o json | jq -r --arg n "$2" '[.spec.template.spec.containers[0].env[]? | select(.name == $n) | .value] | first // ""'; }
pod_image() { k get pods -l "werft.session-id=$1" -o json | jq -r '[.items[].spec.containers[0].image] | unique | join(",")'; }
runtime_of() {
  docker run --rm -i --network none --entrypoint bun "$1" run apps/worker/src/image-runtime.ts <<<'{}' | jq -c 'del(.profiles)'
}
# release_images <digest> <time> [runtime]: files/release-images.json of a
# package; the runtime is A's unless given.
release_images() {
  jq -n --arg repo "${image_repo}-worker" --arg d "$1" --arg t "$2" --argjson r "${3:-${runtime_a:-}}" \
    '[{repository: $repo, digest: $d, runtime: $r, releasedAt: $t}]'
}
next_workers() {
  jq -n -f "$root/deploy/helm/werft/files/next-workers.jq" --arg phase "$1" \
    --slurpfile deployed "$2" --slurpfile release "$3" --argjson known "$4"
}

# From a published release to this checkout, as the docs' procedure goes:
# the egress proxy, then the control plane (the workers stay the release's),
# then the worker list, each a helm upgrade of a package that names this
# checkout's images. S1's worker, started on the release, keeps waiting and
# completes; S2, paused on the release, resumes on this checkout's worker from
# the checkpoint the release's worker sealed.
if [ -n "$FROM_RELEASE" ]; then
  step "upgrade from ${FROM_RELEASE}"
  image_of() { k get "deploy/${fullname}-$1" -o jsonpath='{.spec.template.spec.containers[0].image}'; }
  # Without the sessions start_sessions makes meanwhile.
  rows() {
    local but
    but="$(sed "s/.*/,'&'/" "$work"/started-* 2>/dev/null | tr -d '\n')"
    k exec deploy/postgres -- psql -U postgres -d sessions -Atc \
      "select (select count(*) from sessions where id::text not in (''${but})) || ' ' ||
        (select count(*) from checkpoints where session_id::text not in (''${but}))"
  }
  # built <app>: the registry digest of up.sh's build of this checkout.
  built() { docker inspect --format '{{index .RepoDigests 0}}' "${image_repo}-$1:dev" | sed 's/.*@//'; }
  control_host_new="$(built control-host)"
  egress_proxy_new="$(built egress-proxy)"
  worker_new="$(built worker)"
  for digest in "$control_host_new" "$egress_proxy_new" "$worker_new"; do
    [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "this checkout's image has no registry digest: '${digest}'"
  done
  # The package of this checkout: its chart with this build's worker as the
  # release image, newer than the installed one.
  rm -rf "$work/target"
  cp -R "$root/deploy/helm/werft" "$work/target"
  # Of another engine build than the release's, it names that one, as images.yml
  # has a release do (.github/scripts/restorable-runtimes.sh): S2 is to resume
  # on it from what that build sealed.
  runtime_new="$(runtime_of "${image_repo}-worker:dev" | jq -c --argjson old "$(env_of scheduler WORKER_IMAGES)" '
    ($old[0].runtime | {sdkVersion, cliVersion}) as $build
    | if {sdkVersion, cliVersion} == $build then . else .restorableRuntimes = [$build] end')"
  engine_moved="$(jq 'has("restorableRuntimes")' <<<"$runtime_new")"
  echo "this checkout runs another engine build than ${FROM_RELEASE}: ${engine_moved}"
  release_images "$worker_new" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$runtime_new" \
    >"$work/target/files/release-images.json"
  cat "$work/target/files/release-images.json"
  # The values of the installation: what up.sh gave, never the release's own.
  installation=(-f "$work/release-values.json")
  # release_upgrade <values file> [helm flag]: one helm upgrade of the package;
  # its hook must say proceed with no session to approve.
  release_upgrade() {
    # shellcheck disable=SC2086
    helm upgrade "$RELEASE" "$work/target" --namespace "$NAMESPACE" "${installation[@]}" -f "$1" \
      --set-json 'upgrade.approvedSessions=[]' --wait --timeout 10m ${2:-}
    rollout
    verdict="$(k logs "job/${fullname}-upgrade-check" | jq -c 'select(.verdict)')"
    echo "upgrade-check: ${verdict}"
    echo "$verdict" | jq -e '.verdict == "proceed" and .affected == []' >/dev/null ||
      fail "upgrade-check did not say proceed with nothing to approve"
  }
  if ! printf 'v0.11.0\n%s\n' "$FROM_RELEASE" | sort -V -C; then
    step "an upgrade from ${FROM_RELEASE}, which skips v0.11.0, stops and changes nothing"
    if said="$(helm upgrade "$RELEASE" "$work/target" --namespace "$NAMESPACE" "${installation[@]}" --timeout 10m \
      --set-json "images.workers=$(jq -c . "$work/target/files/release-images.json")" \
      --set "images.controlHost.repository=${image_repo}-control-host,images.controlHost.digest=${control_host_new}" \
      --set "images.egressProxy.repository=${image_repo}-egress-proxy,images.egressProxy.digest=${egress_proxy_new}" 2>&1)"; then
      fail "the upgrade went through"
    fi
    echo "$said"
    grep -qF 'upgrade to v0.11.0 first' <<<"$said" || fail "it was refused for another reason"
    [ "$(helm status "$RELEASE" --namespace "$NAMESPACE" -o json | jq -c '[.version, .info.status]')" = "[${base},\"deployed\"]" ] ||
      fail "the release is no longer revision ${base}, deployed"
    [ "$(worker_pods "$s1")" = "$worker_before" ] || fail "S1's worker Pod changed: $(worker_pods "$s1")"
    wait_turn "$(new_session '{"id":"skip-new","steps":[],"final":"still on the release"}')" 1
    echo "S1 waits on in ${worker_before}, and a new session ran its turn on ${FROM_RELEASE}"
    pass
    exit 0
  fi
  # worker_rules_on <yes|no>: whether the rules on worker Pods are there, and the
  # scheduler without Secrets; no is how a release before both has it.
  worker_rules_on() {
    local drawn secrets want="2 no"
    [ "$1" = yes ] || want="0 yes"
    drawn="$(kubectl get validatingadmissionpolicies,validatingadmissionpolicybindings \
      -l "app.kubernetes.io/instance=${RELEASE}" -o name | grep -c -- '-worker-pods-' || true)"
    secrets="$(kubectl auth can-i create secrets -n "$NAMESPACE" \
      --as="system:serviceaccount:${NAMESPACE}:${fullname}-scheduler" 2>/dev/null || true)"
    [ "${drawn} ${secrets}" = "$want" ] || fail "worker Pod rules and the scheduler creating Secrets: ${drawn} ${secrets}, not ${want}"
    echo "rules on worker Pods: ${drawn} objects; the scheduler may create Secrets: ${secrets}"
  }
  # start_sessions <tag> <port>: one session after another, each of one turn of
  # 5 s and closed once that ended, until starts-stop. Two of these side by side
  # have sessions waiting, starting and running whenever a scheduler goes.
  start_sessions() {
    local port="$2" pid="" key sid status _
    trap '[ -z "$pid" ] || kill "$pid" 2>/dev/null || true' EXIT
    trap 'exit 1' TERM
    asked() { curl -sS --fail-with-body --max-time 10 "http://127.0.0.1:${port}$1" -H @"$auth" -H 'Content-Type: application/json' "${@:2}" 2>/dev/null; }
    reopen() {
      [ -z "$pid" ] || kill "$pid" 2>/dev/null || true
      kubectl -n "$NAMESPACE" port-forward --address 127.0.0.1 "svc/${fullname}-api" "${port}:3000" >/dev/null 2>&1 &
      pid=$!
      sleep 2
    }
    while [ ! -e "$work/starts-stop" ]; do
      key="$(openssl rand -hex 16)"
      # The same key starts it once, however often the answer was lost.
      until sid="$(asked /v1/sessions -H "Idempotency-Key: ${key}" -d "$(jq -nc --arg r "$KIND_AGENT_ID" '{agent_id: $r, repository_id: "sample-app",
        message: ("GATE-SPEC " + ({id: "upgrade-start", final: "done", steps: [{delayMs: 5000, tool: "Bash", input: {description: "say it", command: "echo started"}}]} | tojson))}')" | jq -er .session_id)"; do
        reopen
      done
      echo "$sid" >>"$work/started-$1"
      for _ in $(seq 1 600); do
        status="$(asked "/v1/sessions/${sid}/turns/1" | jq -r .status)" || reopen
        case "$status" in completed | failed | interrupted | cancelled | outcome_unknown) break ;; esac
        sleep 1
      done
      for _ in 1 2 3 4 5; do
        asked "/v1/sessions/${sid}/terminate" -H "Idempotency-Key: $(openssl rand -hex 16)" \
          -d "$(asked "/v1/sessions/${sid}" | jq -c '{expected_revision: .revision, reason: "upgrade test"}')" >/dev/null && break
        reopen
      done
    done
  }
  starts_pids=""
  starts_begin() {
    rm -f "$work/starts-stop"
    start_sessions "$1" $((API_PORT + 2)) &
    starts_pids=$!
    start_sessions "$1" $((API_PORT + 3)) &
    starts_pids="${starts_pids} $!"
    traffic_pids="$starts_pids"
    sleep 15
  }
  # starts_end <tag>: none of them lost its turn, or had it run twice.
  starts_end() {
    touch "$work/starts-stop"
    # shellcheck disable=SC2086
    wait $starts_pids || fail "the sessions started during the $1 stopped early"
    traffic_pids=""
    turn_sql "SELECT s.id, 'asked ' || s.created_at::time(0), 'turn ' || t.status || ' ' || coalesce(t.started_at::time(0)::text, '-') || ' to ' || coalesce(t.ended_at::time(0)::text, '-'),
        'attempts ' || (SELECT count(*) FROM attempts a WHERE a.session_id = s.id), 'executions ' || (SELECT count(*) FROM executions e WHERE e.session_id = s.id)
      FROM sessions s LEFT JOIN turns t ON t.session_id = s.id
      WHERE s.id::text IN (''$(sed "s/.*/,'&'/" "$work/started-$1" | tr -d '\n')) ORDER BY s.created_at" | tee "$work/pod-starts-$1.log"
    [ "$(wc -l <"$work/pod-starts-$1.log")" -ge 4 ] || fail "too few sessions were started during the $1 to tell"
    ! grep -vE '\|turn completed .*\|attempts 1\|' "$work/pod-starts-$1.log" ||
      fail "a session started during the $1 did not run its turn exactly once"
  }
  # stop_servers <component>...: scaled to none, and gone.
  stop_servers() {
    local component _
    for component in "$@"; do k scale "deploy/${fullname}-${component}" --replicas=0; done
    for _ in $(seq 1 120); do
      [ -n "$(k get pods -l "app.kubernetes.io/component in ($(IFS=,; echo "$*"))" -o name)" ] || return 0
      sleep 1
    done
    fail "still there after scaled to none: $*"
  }
  replicas() { k get deploy "${fullname}"-{api,slack,scheduler,reconciler} -o json | jq -c '[.items[].spec.replicas]'; }
  # Helm 4 applies on the server, where a count scaled by hand is kubectl's
  # field: helm sets it again only when told to. Helm 3 has no such flag.
  take_back=""
  helm upgrade --help >"$work/helm-help"
  if grep -q -- --force-conflicts "$work/helm-help"; then take_back=--force-conflicts; fi
  # A forward to a Pod replaced since it was opened answers nothing.
  open_api
  turn_sql() { k exec deploy/postgres -- psql -U postgres -d sessions -Atqc "$1" </dev/null; }
  # What of the DM turns is still to come, one line each. The slack role marks
  # a web turn (slack_status_reset_at) once nothing of it is left, its next try
  # written or none to come; the row of a sent message itself never ends. A
  # message whose first turn is not queued yet has no such turn to look at.
  open_turns_sql="SELECT 'turn ' || t.id || ' ' || t.state || ', in the queue: ' || coalesce(q.state, '-')
      FROM conversation_turns t LEFT JOIN conversation_turn_queue q ON q.turn_id = t.id
      WHERE t.origin = 'm2' AND t.slack_status_reset_at IS NULL
    UNION ALL
    SELECT 'message ' || i.id || ' with no turn' FROM conversation_inputs i
      WHERE i.client_message_id IS NOT NULL AND i.not_started_reason IS NULL
        AND NOT EXISTS (SELECT 1 FROM conversation_turn_queue q WHERE q.input_id = i.id)"
  # s1_answers <turn>: S1's pending request is allowed, and that turn ends.
  s1_answers() {
    post "/v1/sessions/${s1}/answers" "$(jq -nc --arg r "$request_before" '{request_id: $r, kind: "permission", action: "allow"}')" >/dev/null
    wait_turn "$s1" "$1"
  }
  # A session of 40 days ago, set back in time: its model calls, one of which
  # asked for a tool, and what they cost.
  s_old="$(new_session '{"id":"upgrade-old","final":"old turn done","steps":[{"tool":"Bash","input":{"description":"say it","command":"echo old"}}]}')"
  wait_turn "$s_old" 1
  pause_session "$s_old"
  for _ in $(seq 1 60); do
    [ "$(turn_sql "SELECT count(*) FROM tool_calls WHERE session_id = '${s_old}'")" = 0 ] || break
    sleep 5
  done
  old_day="$(jq -rn 'now - 40 * 86400 | todate[:10]')"
  old_next="$(jq -rn 'now - 39 * 86400 | todate[:10]')"
  old_by="$(turn_sql "SELECT min(ended_at) - '${old_day} 12:00+00' FROM model_calls WHERE session_id = '${s_old}'")"
  turn_sql "SET session_replication_role = replica;
    UPDATE model_calls SET ended_at = ended_at - '${old_by}'::interval, recorded_at = recorded_at - '${old_by}'::interval WHERE session_id = '${s_old}';
    UPDATE provider_usage SET recorded_at = recorded_at - '${old_by}'::interval WHERE session_id = '${s_old}';
    UPDATE turns SET created_at = created_at - '${old_by}'::interval WHERE session_id = '${s_old}';
    UPDATE events SET created_at = created_at - '${old_by}'::interval WHERE session_id = '${s_old}';
    UPDATE sessions SET created_at = created_at - '${old_by}'::interval WHERE id = '${s_old}'"
  # old_reads <file>: what the usage screens are answered of that day: the
  # summary, the list, each call, the tool's way to its call, and the cost. The
  # sessions of start_sessions call Bash as well, more than a default page of it.
  old_reads() {
    local calls id asked="scope=all&period=30d&from=${old_day}T00:00:00Z&to=${old_next}T00:00:00Z"
    calls="$(console GET "/v1/usage/model-calls?${asked}")"
    {
      console GET "/v1/usage/model-calls/summary?${asked}"
      echo "$calls"
      for id in $(jq -r '.items[].id' <<<"$calls"); do console GET "/v1/usage/model-calls/${id}"; done
      console GET "/v1/usage/tools/Bash/calls?scope=installation&limit=100&since=${old_day}" |
        jq --arg s "$s_old" '[.calls[] | select(.session_id == $s) | .model_call_id]'
      console GET "/v1/usage/series?scope=installation&since=${old_day}&until=${old_next}"
    } | jq -S 'if type == "object" then del(.refreshed_at, .usual) else . end' >"$1" # .usual is of the last week
    jq -es --arg s "$s_old" '(.[1].items | length >= 2 and all(.session_id == $s))
      and (.[1].items | map(.id)) as $ids | (.[-2] | length == 1 and (.[0] | IN($ids[])))' "$1" >/dev/null ||
      fail "the calls of ${old_day} are not all told: $(jq -c . "$1")"
  }
  # A session nobody used for long, out of sight and to be deleted in five days.
  # The setting is on, or its booking is let go, and by more days than s_old has.
  console PATCH /v1/installation-config '{"session_cleanup_after_days":50}' >/dev/null
  s_unused="$(new_session '{"id":"upgrade-unused","steps":[],"final":"unused turn done"}')"
  wait_turn "$s_unused" 1
  pause_session "$s_unused"
  turn_sql "INSERT INTO session_cleanups (session_id, workspace_id, state, notice_id, period_days, last_used_at, notified_at, slack_notice, notice_settled_at, deleted_at, purge_after)
    SELECT id, workspace_id, 'deleted', gen_random_uuid(), 50, now() - interval '60 days', now() - interval '2 days', 'no_thread', now() - interval '2 days', now() - interval '2 days', now() + interval '5 days'
    FROM sessions WHERE id = '${s_unused}';
    INSERT INTO hidden_conversations (id, workspace_id, only_session_id, state, reason, hider_saw, hidden_at, deletion_hid)
    SELECT gen_random_uuid(), workspace_id, id, 'delete_scheduled', 'other', false, now() - interval '2 days', true
    FROM sessions WHERE id = '${s_unused}'"
  # unused_booked <when>: it is booked still, and nobody is shown it.
  unused_booked() {
    local booked shown
    booked="$(turn_sql "SELECT c.state || ' ' || h.state FROM session_cleanups c JOIN hidden_conversations h ON h.only_session_id = c.session_id WHERE c.session_id = '${s_unused}'")"
    [ "$booked" = "deleted delete_scheduled" ] || fail "the unused session is '${booked}' $1"
    shown="$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:${API_PORT}/v1/sessions/${s_unused}" -H @"$auth")"
    [ "$shown" = 404 ] || fail "the unused session answers ${shown} $1"
    echo "the unused session is booked and out of sight $1"
  }
  old_reads "$work/old-${FROM_RELEASE}.json"
  echo "model calls of ${old_day}: $(jq -sc '.[1].items | length' "$work/old-${FROM_RELEASE}.json")"
  kind_dm_agent "$API_PORT"
  # Public package downloads, on in a new installation, are turned off for the
  # checks' agent and for agents to come, and stay on for the one with no
  # repository: the upgrade is to keep all three.
  downloads="$(console GET /v1/agents | jq -c '[.items[] | select(.slug | endswith("-norepo"))][0]')"
  console PATCH "/v1/agents/$(jq -r .id <<<"$downloads")" '{"packages_enabled":true}' >/dev/null
  checked="$(console GET /v1/agents | jq -r '[.items[] | select(.slug | endswith("-norepo") | not)][0].id')"
  console PATCH "/v1/agents/${checked}" '{"packages_enabled":false}' >/dev/null
  console POST "/v1/workspaces/$(jq -r .workspace_id <<<"$downloads")/new-agent-packages" '{"new_agent_packages":false}' >/dev/null
  # An owner's own values of settings the upgrade fixes or merges, where
  # FROM_RELEASE still has them.
  retired_before="$(console GET /v1/installation-config | jq -c 'has("workspace_gc_min_age_sec")')"
  [ "$retired_before" = false ] ||
    console PATCH /v1/installation-config '{"workspace_gc_min_age_sec":86400,"session_archive_after_days":90,"session_archive_dry_run":true}' >/dev/null
  packages_before="$(agent_packages)"
  echo "public package downloads on ${FROM_RELEASE}: ${packages_before}"
  jq -e '[.[]] | sort == [false, true]' <<<"$packages_before" >/dev/null || fail "not one agent with downloads off and one with them on"
  runtime_pods() {
    k get pods -l app.kubernetes.io/component=conversation-runtime -o json |
      jq -r '.items[] | select(.metadata.deletionTimestamp == null) | "\(.metadata.name) \(.spec.containers[0].image)"' | sort
  }
  k rollout status "deploy/${fullname}-conversation-runtime" --timeout=600s
  runtimes_before="$(runtime_pods)"
  # One DM turn a topic until dm-stop, over a forward of its own that is put up
  # again when a rollout ends its Pod. Each turn is 8 s in the fake model, so
  # some are running whenever a runtime goes.
  send_dms() {
    local n=0 pid="" tries body sent topic=""
    console_port=$((API_PORT + 1))
    trap '[ -z "$pid" ] || kill "$pid" 2>/dev/null || true' EXIT
    trap 'exit 1' TERM
    while [ ! -e "$work/dm-stop" ]; do
      if [ -e "$work/dm-hold" ]; then
        touch "$work/dm-held"
        sleep 1
        continue
      fi
      n=$((n + 1))
      # The first one begins the conversation the topics are of.
      [ "$n" = 1 ] || topic="$(kind_dm_thread)" ||
        { echo "DM ${n} got no topic" >"$work/dm-failed"; return; }
      body="$(jq -nc --arg n "$n" --arg topic "$topic" '{topic_id: (if $topic == "" then null else $topic end), client_message_id: "upgrade-\($n)", body: ("GATE-SPEC " + ({id: "upgrade-dm-\($n)", steps: [{delayMs: 8000, tool: "mcp__conversation__reply", input: {body: "answer \($n)", reason: "asked"}}], final: "done"} | tojson))}')"
      tries=0
      # The same key sends it once, however often the answer was lost.
      until sent="$(console POST "/v1/agents/${agent}/dm/messages" "$body" 2>/dev/null)"; do
        tries=$((tries + 1))
        [ "$tries" -lt 150 ] || { echo "DM ${n} was never taken" >"$work/dm-failed"; return; }
        [ -z "$pid" ] || kill "$pid" 2>/dev/null || true
        kubectl -n "$NAMESPACE" port-forward --address 127.0.0.1 "svc/${fullname}-api" "${console_port}:3000" >/dev/null 2>&1 &
        pid=$!
        sleep 2
      done
      jq -c --arg phase "$(cat "$work/dm-phase")" '{id, topic_id, not_started, phase: $phase}' <<<"$sent" >>"$work/dm-sent.jsonl"
      # A Pod's log goes with it; it says why a turn failed, or a call was cut.
      # Only Running ones: following a Pod before that fails and leaves a file
      # that stops a later try.
      for pod in $(k get pods -l 'app.kubernetes.io/component in (api,slack,conversation-runtime,egress-proxy)' --field-selector=status.phase=Running -o name); do
        [ -e "$work/pod-${pod#pod/}.log" ] || kubectl -n "$NAMESPACE" logs -f "$pod" >"$work/pod-${pod#pod/}.log" 2>/dev/null &
      done
      sleep 3
    done
  }
  echo proxy >"$work/dm-phase"
  send_dms &
  traffic_pid=$!

  old_api="$(image_of api)"
  old_proxy="$(image_of egress-proxy)"
  old_workers="$(env_of scheduler WORKER_IMAGES)"
  echo "${FROM_RELEASE}: api ${old_api}, egress proxy ${old_proxy}, workers ${old_workers}"
  rows_before="$(rows)"
  echo "sessions and checkpoints before: ${rows_before}"

  deployed_values "$work/deployed-from.json"
  jq -e '.images.workers | length > 0' "$work/deployed-from.json" >/dev/null ||
    fail "${FROM_RELEASE}'s package installs no images.workers list; its upgrade is the single-image procedure"
  next_workers control "$work/deployed-from.json" "$work/target/files/release-images.json" '{}' >"$work/control-phase.json"
  jq --slurpfile d "$work/deployed-from.json" --arg repo "${image_repo}-egress-proxy" --arg digest "$egress_proxy_new" \
    '.images.controlHost = $d[0].images.controlHost | .images.egressProxy = {repository: $repo, digest: $digest}' \
    "$work/control-phase.json" >"$work/proxy-phase.json"
  release_upgrade "$work/proxy-phase.json"
  [ "$(image_of egress-proxy)" = "${image_repo}-egress-proxy@${egress_proxy_new}" ] || fail "the egress proxy runs $(image_of egress-proxy)"
  [ "$(image_of api)" = "$old_api" ] || fail "the proxy phase moved the api to $(image_of api)"
  worker_rules_on no
  echo "egress proxy on this checkout; the api still on ${FROM_RELEASE}"
  echo control >"$work/dm-phase"

  jq --arg repo "$image_repo" --arg ch "$control_host_new" --arg ep "$egress_proxy_new" \
    '.images.controlHost = {repository: ($repo + "-control-host"), digest: $ch}
      | .images.egressProxy = {repository: ($repo + "-egress-proxy"), digest: $ep}' \
    "$work/control-phase.json" >"$work/control-new.json"
  # The migrations the release's servers cannot run on. With none, those serve
  # on while the new ones roll in.
  mkdir "$work/old-migrations"
  k exec "deploy/${fullname}-api" -- ls packages/db/migrations >"$work/old-migrations.txt"
  while read -r name; do : >"$work/old-migrations/${name}"; done <"$work/old-migrations.txt"
  stops_first="$(bun "$root/tests/compat/upgrade-order.ts" stops-first "$work/old-migrations" "$root/packages/db/migrations")"
  replicas_before="$(replicas)"
  s1_turn=1
  if [ -n "$stops_first" ]; then
    printf 'the servers stop before the control phase, for:\n%s\n' "$stops_first"
    # A new chart can change the api's Pod template, which replaces its Pods in
    # the first phase too.
    open_api
    # A worker with no api gives its session up after about a minute, as the
    # guide says, and the stop can last that long. S1 finishes its turn and is
    # paused, and waits again on the release's worker once the api is back.
    s1_answers "$s1_turn"
    pause_session "$s1"
    rows_before="$(rows)"
    # A turn under way when the api goes may be cut, so those sent finish
    # first. One sent from the stop on waits for the new api and is judged as
    # any other.
    touch "$work/dm-hold"
    open_turns="the sender did not hold"
    # A failed turn is tried again after up to 5 minutes.
    for _ in $(seq 1 600); do
      if [ -e "$work/dm-held" ]; then
        open_turns="$(turn_sql "$open_turns_sql")"
        [ -n "$open_turns" ] || break
      fi
      sleep 1
    done
    [ -z "$open_turns" ] || fail "DM turns were still under way before the stop: ${open_turns}"
    stop_servers api slack scheduler
    rm "$work/dm-hold"
  fi
  # A session whose worker has no api for long is taken up again, so none is
  # started across a stop.
  [ -n "$stops_first" ] || starts_begin control
  control_from="$(date -u +%s)"
  release_upgrade "$work/control-new.json" "${stops_first:+$take_back}"
  worker_rules_on yes
  [ -n "$stops_first" ] || starts_end control
  [ "$(replicas)" = "$replicas_before" ] || fail "the control phase left $(replicas) servers, not ${replicas_before}"
  for component in api scheduler reconciler; do
    [ "$(image_of "$component")" = "${image_repo}-control-host@${control_host_new}" ] ||
      fail "the ${component} runs $(image_of "$component") after the control phase"
  done
  [ "$(env_of scheduler WORKER_IMAGES)" = "$old_workers" ] || fail "the control phase changed the workers to $(env_of scheduler WORKER_IMAGES)"
  # The scheduler reads the check only by what the migrate Job stored here.
  due="$(k exec deploy/postgres -- psql -U postgres -d sessions -Atc \
    "select details->'due' from isolation_checks where kind = 'worker' order by checked_at desc limit 1")"
  echo "isolation checks of the control phase: ${due}"
  jq -e --arg job "${fullname}-isolation-check" --argjson from "$control_from" \
    '.jobs == [$job] and (.since | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601) >= $from' <<<"$due" >/dev/null ||
    fail "the control phase's migrate Job did not store its isolation check"
  open_api
  if [ -n "$stops_first" ]; then
    [ "$(rows)" = "$rows_before" ] || fail "the control phase left $(rows) session and checkpoint rows, not ${rows_before}"
    resumed="$(post "/v1/sessions/${s1}/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/${s1}" | jq .revision)" '{expected_revision: $r}')")"
    settle_receipt "$(jq -r .receipt_id <<<"$resumed")" resume
    wait_session "active" '.admission_state == "active"' "$s1"
    s1_turn=2
    post "/v1/sessions/${s1}/messages" "$(jq -nc --arg m 'GATE-SPEC {"id":"upgrade-wait-again","final":"approved again","steps":[{"tool":"Write","input":{"file_path":".kube/up-again.txt","content":"upgrade\n"}}]}' '{message: $m}')" >/dev/null
    wait_session "waiting for input" '.status == "needs_input"' "$s1"
    request_before="$(get "/v1/sessions/${s1}/pending-requests" | jq -r '.items[0].request_id')"
    [ -n "$request_before" ] && [ "$request_before" != null ] || fail "S1 has no pending request after the stop"
    parks_late "$s1"
    worker_before="$(worker_pods "$s1")"
    [ "$(echo "$worker_before" | grep -c .)" = 1 ] || fail "S1 does not have exactly one worker Pod: ${worker_before}"
    [ "$(pod_image "$s1")" = "$(jq -r '.[0].image' <<<"$old_workers")" ] || fail "S1 runs $(pod_image "$s1"), not ${FROM_RELEASE}'s worker"
    rows_before="$(rows)"
  fi
  [ "$(get "/v1/sessions/${s1}/pending-requests" | jq -r '.items[0].request_id')" = "$request_before" ] ||
    fail "S1's pending request changed across the control phase"
  [ "$(worker_pods "$s1")" = "$worker_before" ] || fail "S1's worker Pod changed: $(worker_pods "$s1")"
  # A new chart can change the runtime's Pod template, which replaces the Pods
  # in the first phase too, beside the egress proxy.
  runtimes_control="$(runtime_pods)"
  [ "$runtimes_control" = "$runtimes_before" ] || printf 'runtimes already replaced before the worker phase:\n%s\n' "$runtimes_control"
  echo "control plane on this checkout; S1 still waits on ${request_before} in ${worker_before}"
  echo workers >"$work/dm-phase"

  deployed_values "$work/deployed-control.json"
  next_workers final "$work/deployed-control.json" "$work/target/files/release-images.json" '{}' >"$work/workers.json"
  jq -e --arg n "$worker_new" '.images.workers[0].digest == $n' "$work/workers.json" >/dev/null ||
    fail "next-workers put $(jq -c '[.images.workers[].digest]' "$work/workers.json") first, not this checkout's worker"
  jq --slurpfile c "$work/control-new.json" '.images.controlHost = $c[0].images.controlHost | .images.egressProxy = $c[0].images.egressProxy' \
    "$work/workers.json" >"$work/workers-new.json"
  release_upgrade "$work/workers-new.json"
  env_of scheduler WORKER_IMAGES | jq -e --arg n "${image_repo}-worker@${worker_new}" '.[0].image == $n' >/dev/null ||
    fail "the scheduler's newest worker is not this checkout's: $(env_of scheduler WORKER_IMAGES)"
  rows_after="$(rows)"
  echo "sessions and checkpoints after: ${rows_after}"
  [ "$rows_after" = "$rows_before" ] || fail "the upgrade left ${rows_after} session and checkpoint rows, not ${rows_before}"

  open_api
  [ "$(get "/v1/sessions/${s1}" | jq -r .status)" = needs_input ] || fail "S1 no longer waits for input"
  [ "$(get "/v1/sessions/${s1}/pending-requests" | jq -r '.items[0].request_id')" = "$request_before" ] ||
    fail "S1's pending request changed across the upgrade"
  [ "$(worker_pods "$s1")" = "$worker_before" ] || fail "S1's worker Pod changed: $(worker_pods "$s1")"
  prefix_kept "$s1" "$work/ids-s1-before"
  prefix_kept "$s2" "$work/ids-s2-before"
  s1_answers "$s1_turn"
  echo "S1 answered on this checkout; its turn completed on ${FROM_RELEASE}'s worker"
  resumed="$(post "/v1/sessions/${s2}/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/${s2}" | jq .revision)" '{expected_revision: $r}')")"
  settle_receipt "$(echo "$resumed" | jq -r .receipt_id)" resume
  wait_session "active" '.admission_state == "active"' "$s2"
  restored="$(get "/v1/receipts/$(echo "$resumed" | jq -r .receipt_id)" | jq '.result.checkpoint_revision')"
  [ "$restored" = "$checkpoint_before" ] || fail "S2 resumed from revision ${restored}, not the ${checkpoint_before} it paused at"
  post "/v1/sessions/${s2}/messages" "$(jq -nc --arg m 'GATE-SPEC {"id":"upgrade-second","steps":[],"final":"turn two done"}' '{message: $m}')" >/dev/null
  wait_turn "$s2" 2
  node_room "after the upgrade"
  [ "$(pod_image "$s2")" = "${image_repo}-worker@${worker_new}" ] || fail "S2 runs $(pod_image "$s2"), not this checkout's worker"
  echo "S2 resumed from ${FROM_RELEASE}'s checkpoint revision ${restored} and ran turn 2 on this checkout's worker"
  pass

  # Both proxies are this checkout's now: a stopping one lets the calls under
  # way finish and holds no other call back meanwhile.
  step "DM turns are answered while the egress proxies are replaced"
  echo proxy_again >"$work/dm-phase"
  # One model call that a stopping proxy waits on for longer than a held call
  # would be kept (20 s), so that a hold shows in the turns sent meanwhile.
  body="$(jq -nc '{topic_id: null, client_message_id: "upgrade-held", body: ("GATE-SPEC " + ({id: "upgrade-dm-held", steps: [{delayMs: 70000, tool: "mcp__conversation__reply", input: {body: "held answer", reason: "asked"}}], final: "done"} | tojson))}')"
  console POST "/v1/agents/${agent}/dm/messages" "$body" |
    jq -c '{id, topic_id, not_started, phase: "held"}' >>"$work/dm-sent.jsonl"
  sleep 10
  restarted="$(date -u +%s)"
  old_proxies="$(k get pods -l app.kubernetes.io/component=egress-proxy -o name)"
  k rollout restart "deploy/${fullname}-egress-proxy" >/dev/null
  k rollout status "deploy/${fullname}-egress-proxy" --timeout=600s
  # A replaced Pod is still finishing its calls when the rollout is done.
  # shellcheck disable=SC2086
  k wait --for=delete $old_proxies --timeout=200s
  pass

  step "DM turns are answered while the conversation runtimes roll one by one"
  touch "$work/dm-stop"
  wait "$traffic_pid" || fail "the DM sender stopped early"
  traffic_pid=""
  [ ! -e "$work/dm-failed" ] || fail "$(cat "$work/dm-failed")"
  runtimes_after="$(runtime_pods)"
  printf 'runtimes on %s:\n%s\nruntimes now:\n%s\n' "$FROM_RELEASE" "$runtimes_before" "$runtimes_after"
  [ "$(grep -c "${image_repo}-worker@${worker_new}" <<<"$runtimes_after")" = "$RUNTIME_REPLICAS" ] ||
    fail "not ${RUNTIME_REPLICAS} runtimes on this checkout's worker image"
  # A follower can end early; the Pods still up are read again.
  for pod in $(k get pods -l 'app.kubernetes.io/component in (api,slack,conversation-runtime,egress-proxy)' -o name); do
    k logs "$pod" >"$work/pod-${pod#pod/}.log"
  done
  # dm_turns: what became of each message sent, one JSON line each.
  dm_turns() {
    local message
    while read -r message; do
      console GET "/v1/agents/${agent}/dm/topics/$(jq -r .topic_id <<<"$message")" |
        jq -c --argjson m "$message" '$m + {turns: [.messages[] | select(.id == $m.id) | .turns[] | {id, attempt, state, decision, end_reason, started_at, ended_at, answered: (.answer != null)}]}'
    done <"$work/dm-sent.jsonl"
  }
  for _ in $(seq 1 30); do
    dm_turns >"$work/dm-turns.jsonl"
    jq -es 'all(.[]; (.turns | length > 0) and all(.turns[]; .state == "ended"))' "$work/dm-turns.jsonl" >/dev/null && break
    sleep 10
  done
  # sent, answered_once and answered_twice count messages; ends counts their
  # turns, of which a message may have more than one.
  tally_of() {
    jq -sc --arg phase "$1" 'def replies: [.turns[] | select(.decision == "reply")] | length;
      map(select($phase == "" or .phase == $phase))
      | {sent: length, answered_once: map(select(replies == 1)) | length, answered_twice: map(select(replies > 1)) | length,
         not_started: map(select(.not_started != null)) | length,
         ends: ([.[].turns[] | .end_reason // .state] | group_by(.) | map({(.[0]): length}) | add // {})}' "$work/dm-turns.jsonl"
  }
  for phase in proxy control workers held proxy_again; do
    echo "DM turns sent in the ${phase} phase: $(tally_of "$phase")"
  done
  echo "DM turns in all: $(tally_of "")"
  # Every message that took anything but one turn.
  jq -c 'select((.turns | length) != 1 or .turns[0].decision != "reply")' "$work/dm-turns.jsonl"
  grep -h 'conversation_turn\.report_failed\|serve_failed\|runner_failed\|Proxy stopping cut' "$work"/pod-*.log || true
  # calls_of <condition>: the model calls of those turns.
  calls_of() {
    turn_sql "SELECT 'its model call: ' || c.state || ', started ' || coalesce(c.started_at::text, '-') || ', ended ' || coalesce(c.ended_at::text, '-') || ', call ' || c.id
      FROM conversation_calls c JOIN conversation_turns t ON t.id = c.conversation_turn_id
      WHERE $1 ORDER BY c.created_at"
  }
  # Each turn a runtime failed, beside what the server kept of it. The server
  # keeps a decision as the reply tool is called, so a turn whose last model
  # call failed after that was answered, and the tallies count it as decided.
  # Runtimes before v0.6.20 log the turn's id as turn_id.
  grep -h 'conversation_turn\.ended.*"failed"' "$work"/pod-*.log |
    jq -r '"\(.conversation_turn_id // .turn_id) \(.timestamp) \(.version) \(.fields.reason) \(.fields.detail // "-") \(.fields.duration_ms)"' >"$work/dm-failed-turns" || true
  : >"$work/dm-answered-first"
  tried_again=0
  while read -r turn at version reason detail took; do
    decision="$(turn_sql "SELECT coalesce(decision, 'none') FROM conversation_turns WHERE id = '${turn}'")" || decision=unknown
    if [ "$decision" = none ]; then tried_again=$((tried_again + 1)); else echo "$turn" >>"$work/dm-answered-first"; fi
    echo "failed turn ${turn}: ${at}, runtime ${version}, ${reason}/${detail} after ${took} ms, decision ${decision}"
    calls_of "t.id = '${turn}'" | tee "$work/dm-calls" || true
    while read -r call; do
      grep -F "$call" "$work"/pod-*.log | sed -n 's|.*/pod-||; 1,20p' || true
    done < <(sed -n 's/.*, call //p' "$work/dm-calls")
  done <"$work/dm-failed-turns"
  # answers: how many the person was given to the message of each such turn.
  answers="$(jq -sc --rawfile failed "$work/dm-answered-first" '($failed | split("\n")) as $failed
    | [.[] | select(any(.turns[]; .id | IN($failed[]))) | [.turns[] | select(.answered)] | length]' "$work/dm-turns.jsonl")"
  echo "turns a runtime failed: $(jq length <<<"$answers") after their answer was recorded, ${tried_again} before it"
  echo "answers the person got to each message whose turn failed after its answer: ${answers}"
  jq -e --argjson turns "$(grep -c . "$work/dm-answered-first" || true)" 'length == $turns and all(. == 1)' <<<"$answers" >/dev/null ||
    fail "a turn that failed after its answer was recorded lost the answer or gave it twice"
  # A message no turn answered: whether a model call of it was left open, which
  # is not tried again.
  jq -r 'select(all(.turns[]; .decision != "reply")) | "\(.id) \(.topic_id) \(.phase)"' "$work/dm-turns.jsonl" >"$work/dm-unanswered"
  while read -r message topic phase; do
    echo "::warning::DM ${message}, sent in the ${phase} phase, was not answered"
    calls_of "t.topic_id = '${topic}'" || true
  done <"$work/dm-unanswered"
  # What the api and the proxies warned of. The run may still pass, so the
  # workflow is told to keep the logs all the same.
  if [ -s "$work/dm-unanswered" ] || [ -s "$work/dm-failed-turns" ]; then
    grep -H '"level":"\(warn\|error\)"' "$work"/pod-*-api-*.log "$work"/pod-*-egress-proxy-*.log | sed 's|.*/pod-||' | tail -n 150 || true
    [ -z "${GITHUB_OUTPUT:-}" ] || echo "failed_turns=true" >>"$GITHUB_OUTPUT"
  fi
  # The worker phase replaces the runtimes and nothing else. The release's egress
  # proxy may cut the model calls under way, so the counts of the first two
  # phases are not judged; a turn lost with its runtime fails in any phase.
  tally="$(tally_of workers)"
  jq -e '.sent >= 10 and .answered_once == .sent and .answered_twice == 0 and .not_started == 0' <<<"$tally" >/dev/null ||
    fail "a DM sent while the runtimes rolled was not answered exactly once: ${tally}"
  tally="$(tally_of proxy_again)"
  jq -e '.sent >= 5 and .answered_once == .sent and .answered_twice == 0 and .not_started == 0' <<<"$tally" >/dev/null ||
    fail "a DM sent while the egress proxies were replaced was not answered exactly once: ${tally}"
  # seconds: how long a message took, from its first turn to its last one's
  # end, whole seconds. A turn cut on its way to a runtime is tried again.
  seconds='def at: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601; ([.turns[].ended_at | at] | max) - ([.turns[].started_at | at] | min)'
  slowest="$(jq -s "[.[] | select(.phase == \"proxy_again\") | ${seconds}] | max" "$work/dm-turns.jsonl")"
  echo "slowest answer to a DM sent while the egress proxies were replaced: ${slowest} s"
  jq -e '(.ends.failed // 0) == 0' <<<"$tally" >/dev/null && [ "$slowest" -lt 25 ] ||
    fail "a model call was held back while a proxy waited for another: ${tally}, slowest ${slowest} s"
  jq -es --argjson restarted "$restarted" 'def at: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
    [.[] | select(.phase == "held") | .turns] as $held
    | ($held | length) == 1 and ($held[0] | length) == 1
      and $held[0][0].decision == "reply" and ($held[0][0].ended_at | at) - $restarted >= 30' \
    "$work/dm-turns.jsonl" >/dev/null ||
    fail "the call held across the proxy restart did not answer at its first attempt: $(grep '"held"' "$work/dm-turns.jsonl")"
  # A proxy being replaced may cut a turn on its way to a runtime, which is
  # tried again: only the other phases may lose none.
  tally="$(tally_of "")"
  lost="$(jq -s '[.[] | select(.phase | startswith("proxy") | not) | .turns[] | select(.end_reason == "lease_expired")] | length' "$work/dm-turns.jsonl")"
  jq -e --argjson lost "$lost" '.answered_twice == 0 and $lost == 0 and (.ends.not_taken // 0) == 0' <<<"$tally" >/dev/null ||
    fail "the upgrade lost a turn with its runtime, or answered one twice: ${tally}"
  pass

  # Only a new installation starts with public package downloads on.
  step "the upgrade turns no public package downloads on"
  packages_after="$(agent_packages)"
  echo "public package downloads after the upgrade: ${packages_after}"
  [ "$packages_after" = "$packages_before" ] || fail "the upgrade changed an agent's downloads: ${packages_before}"
  # said <sid> <text>: a tool's answer in the session's events holds it.
  said() {
    local _
    for _ in $(seq 1 10); do
      curl -sSN --max-time 6 "http://127.0.0.1:${API_PORT}/v1/sessions/$1/events" -H @"$auth" 2>/dev/null >"$work/said" || true
      grep -oE -m 1 "$2" "$work/said" | sed -n 1p && return 0
    done
    fail "session $1 never said '$2'"
  }
  # download <id>: a prompt that asks the npm registry; npm keeps a refusal's
  # reason to itself, and curl shows it.
  download() {
    # shellcheck disable=SC2016
    jq -nc --arg id "$1" '"GATE-SPEC " + ({id: $id, steps: [{tool: "Bash", input: {description: "ask the npm registry",
      command: "npm view is-odd@3.0.1 dist.tarball 2>&1; curl -sS \"$(npm config get registry)is-odd\" | cut -c 1-600"}}], final: "asked"} | tojson)'
  }
  post "/v1/sessions/${s2}/messages" "$(jq -nc --argjson m "$(download upgrade-off)" '{message: $m}')" >/dev/null
  wait_turn "$s2" 3
  said "$s2" 'packages_off'
  echo "S2, whose agent has downloads off, was refused by the registry route"
  # S1's worker goes, so that the next one fits the node.
  paused="$(post "/v1/sessions/${s1}/pause" "$(jq -nc --argjson r "$(get "/v1/sessions/${s1}" | jq .revision)" '{expected_revision: $r, reason: "upgrade test"}')")"
  settle_receipt "$(jq -r .receipt_id <<<"$paused")" pause
  s5="$(post /v1/sessions "$(jq -nc --argjson m "$(download upgrade-on)" --arg a "$(jq -r .id <<<"$downloads")" '{agent_id: $a, message: $m}')" | jq -r .session_id)"
  wait_turn "$s5" 1
  said "$s5" 'is-odd-3\.0\.1\.tgz'
  echo "a session of the agent with downloads on got its answer"

  model="$(console GET /v1/connections | jq -r '.items[0].models[0]')"
  # new_agent <slug>: whether an agent made now starts with downloads on.
  new_agent() {
    console POST /v1/agents "$(jq -nc --arg s "$1" --arg model "$model" --argjson a "$downloads" '{slug: $s, name: $s, managing_team_id: $a.managing_team_id,
      card: {role: "upgrade check", instructions: "Answer briefly.", language: "en", model: $model, capabilities: {mcp: null}, rules: []}}')" |
      jq .agent.packages_enabled
  }
  made="$(new_agent upgrade-made)"
  echo "an agent made after the upgrade: ${made}"
  [ "$made" = false ] || fail "an agent made after the upgrade starts with downloads ${made}"
  workspace="$(jq -r .workspace_id <<<"$downloads")"
  console POST "/v1/workspaces/${workspace}/new-agent-packages" '{"new_agent_packages":true}'
  made="$(new_agent upgrade-made-on)"
  echo "an agent made after an owner turned the default on: ${made}"
  [ "$made" = true ] || fail "an agent made after an owner turned the default on starts with downloads ${made}"
  [ "$(agent_packages | jq -c --argjson b "$packages_before" 'with_entries(select(.key | in($b)))')" = "$packages_before" ] ||
    fail "the default changed an agent that existed: $(agent_packages)"
  pass

  if [ "$retired_before" = true ]; then
    step "the values of settings that are gone are carried"
    kept="$(turn_sql "SELECT value #>> '{}' FROM installation_config WHERE key = 'workspace_gc_min_age_sec'")"
    [ "$kept" = 86400 ] || fail "workspaces ${FROM_RELEASE} made are kept by '${kept}', not 86400 s"
    carried="$(console GET /v1/installation-config | jq -c '{archiving: .session_archiving.value, gone: (has("workspace_gc_min_age_sec") or has("session_archive_dry_run"))}')"
    [ "$carried" = '{"archiving":{"mode":"count","after_days":90},"gone":false}' ] ||
      fail "the archive settings came over as ${carried}"
    pass
  fi

  # The chart's own job moves the old calls out of the database, and every read
  # answers as before.
  step "old model calls move to the bucket and read the same"
  # Their idle workers hold memory the job and the rollback's surge Pods need.
  pause_session "$s2"
  pause_session "$s5"
  archiving="$(console GET /v1/installation-config | jq -c '.session_archiving.value')"
  console PATCH /v1/installation-config \
    "{\"session_archiving\":{\"mode\":\"move\",\"after_days\":30},\"expected_session_archiving\":${archiving}}" >/dev/null
  # The reconciler adds a day up and counts it again before it may move.
  for _ in $(seq 1 60); do
    [ "$(turn_sql "SELECT checked FROM model_call_added_days WHERE day = '${old_day}'")" != t ] || break
    sleep 5
  done
  old_reads "$work/old-in-database.json"
  k create job archive-old --from="cronjob/${fullname}-session-archive"
  k wait --for=condition=complete job/archive-old --timeout=300s || fail "the archive job did not complete: $(k logs job/archive-old)"
  k logs job/archive-old
  left="$(turn_sql "SELECT (SELECT count(*) FROM model_calls WHERE session_id = '${s_old}') || ' ' || (SELECT count(*) FROM model_call_archives WHERE day = '${old_day}')")"
  [ "$left" = "0 1" ] || fail "calls left and parts written: ${left}, not 0 1"
  old_reads "$work/old-moved.json"
  diff "$work/old-in-database.json" "$work/old-moved.json" || fail "the calls of ${old_day} read otherwise once moved"
  pass

  unused_booked "after the upgrade"

  # The database stays as this checkout's migrate left it: a rollback runs no
  # hook, so the release's roles must start on it as it is, or, where they had
  # to stop for a migration, as the guide's SQL leaves it.
  step "helm rollback to ${FROM_RELEASE}"
  checkpoint_of() { get "/v1/sessions/$1" | jq '.durability.checkpoint_revision'; }
  s1_checkpoint="$(checkpoint_of "$s1")"
  s2_checkpoint="$(checkpoint_of "$s2")"
  event_ids "$s1" >"$work/ids-s1-rollback"
  event_ids "$s2" >"$work/ids-s2-rollback"
  rows_before="$(rows)"
  # The docs' direct check, since no hook judges a rollback.
  direct="$(k exec "deploy/${fullname}-api" -- env \
    UPGRADE_DEPLOYED_WORKER_IMAGES="$(env_of scheduler WORKER_IMAGES)" \
    UPGRADE_DEPLOYED_WORKER_GATEWAY_URL="$(env_of scheduler WORKER_GATEWAY_URL)" \
    WORKER_GATEWAY_URL="$(env_of scheduler WORKER_GATEWAY_URL)" \
    WORKER_IMAGES="$old_workers" \
    bun run apps/control-host/src/cli/upgrade-check.ts 2>&1 | jq -c 'select(.verdict?)' 2>/dev/null || true)"
  echo "direct check before the rollback: ${direct}"
  if [ "$engine_moved" = true ]; then
    # What this checkout's worker sealed, the release's cannot resume.
    jq -e --arg a "$s2" --arg b "$s5" '.verdict == "refused" and ([.affected[].sessionId] | sort) == ([$a, $b] | sort)' <<<"$direct" >/dev/null ||
      fail "the direct check from this checkout to ${FROM_RELEASE} did not name S2 and ${s5} alone"
  else
    echo "$direct" | jq -e '.verdict == "proceed" and .affected == []' >/dev/null ||
      fail "the direct check from this checkout to ${FROM_RELEASE} did not say proceed"
  fi
  hook_uids() { k get "job/${fullname}-upgrade-check" "job/${fullname}-migrate" -o jsonpath='{.items[*].metadata.uid}'; }
  hooks_before="$(hook_uids)"
  if [ -n "$stops_first" ]; then
    # shellcheck disable=SC2086
    bun "$root/packages/db/src/testing/way-back.ts" $stops_first >"$work/way-back.sql"
    stop_servers api slack scheduler reconciler
    k exec -i deploy/postgres -- psql -U postgres -d sessions -q -v ON_ERROR_STOP=1 <"$work/way-back.sql"
    echo "the servers stopped and the guide's way back ran: $(wc -l <"$work/way-back.sql") lines of SQL"
  fi
  [ -n "$stops_first" ] || starts_begin rollback
  # shellcheck disable=SC2086
  helm rollback "$RELEASE" "$base" --namespace "$NAMESPACE" --wait --timeout 10m ${stops_first:+$take_back}
  rollout
  worker_rules_on no
  [ -n "$stops_first" ] || starts_end rollback
  [ "$(replicas)" = "$replicas_before" ] || fail "the rollback left $(replicas) servers, not ${replicas_before}"
  k rollout status "deploy/${fullname}-conversation-runtime" --timeout=600s
  helm history "$RELEASE" --namespace "$NAMESPACE"
  [ "$(hook_uids)" = "$hooks_before" ] || fail "a hook Job was created by the rollback"
  for component in api scheduler reconciler; do
    [ "$(image_of "$component")" = "$old_api" ] || fail "the ${component} runs $(image_of "$component") after the rollback"
  done
  [ "$(image_of egress-proxy)" = "$old_proxy" ] || fail "the egress proxy runs $(image_of egress-proxy) after the rollback"
  [ "$(env_of scheduler WORKER_IMAGES)" = "$old_workers" ] || fail "the rollback left the workers at $(env_of scheduler WORKER_IMAGES)"
  [ "$(rows)" = "$rows_before" ] || fail "the rollback left $(rows) session and checkpoint rows, not ${rows_before}"
  # Waits for /readyz, which the release answers only on migrations it accepts.
  open_api
  echo "${FROM_RELEASE} is ready on the upgraded database: api ${old_api}, no hook ran, rows ${rows_before}"
  old_reads "$work/old-rolled-back.json"
  diff "$work/old-${FROM_RELEASE}.json" "$work/old-rolled-back.json" || fail "${FROM_RELEASE} reads the moved calls of ${old_day} otherwise than before"
  echo "${FROM_RELEASE} tells the moved calls of ${old_day} as it did before the upgrade"

  old_worker="$(jq -r '.[0].image' <<<"$old_workers")"
  # resume <sid>: asks for it, and prints the receipt's id.
  resume() {
    post "/v1/sessions/$1/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/$1" | jq .revision)" '{expected_revision: $r}')" | jq -r .receipt_id
  }
  # runs_on_release <name> <sid> <checkpoint> <turn>: it resumes from that
  # checkpoint, and runs that turn on the release's worker.
  runs_on_release() {
    local name="$1" sid="$2" checkpoint="$3" turn="$4" receipt
    receipt="$(resume "$sid")"
    settle_receipt "$receipt" resume
    wait_session "active" '.admission_state == "active"' "$sid"
    [ "$(get "/v1/receipts/${receipt}" | jq '.result.checkpoint_revision')" = "$checkpoint" ] ||
      fail "${name} did not resume from the checkpoint it paused at"
    post "/v1/sessions/${sid}/messages" "$(jq -nc --arg m "GATE-SPEC {\"id\":\"rollback-${name}\",\"steps\":[],\"final\":\"rollback turn done\"}" '{message: $m}')" >/dev/null
    wait_turn "$sid" "$turn"
    [ "$(pod_image "$sid")" = "$old_worker" ] || fail "${name} runs $(pod_image "$sid"), not ${FROM_RELEASE}'s worker"
    pause_session "$sid"
  }
  prefix_kept "$s1" "$work/ids-s1-rollback"
  prefix_kept "$s2" "$work/ids-s2-rollback"
  if [ "$engine_moved" = true ]; then
    resume "$s2" >/dev/null
    wait_session "waiting for its recovery" '.admission_state == "recovery_required"' "$s2"
    held="$(turn_sql "SELECT restore_failure_reason FROM sessions WHERE id = '${s2}'")"
    [ "$held" = incompatible_checkpoint ] || fail "S2 waits for its recovery for '${held}'"
    [ "$(checkpoint_of "$s2")" = "$s2_checkpoint" ] || fail "S2 no longer has the checkpoint it paused at"
    [ -z "$(worker_pods "$s2")" ] || fail "S2 waits for its recovery and has a worker Pod"
    echo "S2, which ended its last turn on this checkout's engine, waits in recovery_required with its checkpoint"
    runs_on_release S1 "$s1" "$s1_checkpoint" "$((s1_turn + 1))"
    echo "S1 resumed from ${FROM_RELEASE}'s own checkpoint and ran turn $((s1_turn + 1)) on its worker"
  else
    runs_on_release S2 "$s2" "$s2_checkpoint" 4
    echo "S2 resumed from this checkout's checkpoint and ran turn 4 on ${FROM_RELEASE}'s worker"
  fi
  s6="$(new_session '{"id":"rollback-new","steps":[],"final":"rollback turn done"}')"
  wait_turn "$s6" 1
  [ "$(pod_image "$s6")" = "$old_worker" ] || fail "a new session runs $(pod_image "$s6"), not ${FROM_RELEASE}'s worker"
  echo "a new session ran its turn on ${FROM_RELEASE}'s worker"

  body="$(jq -nc '{topic_id: null, client_message_id: "rollback-dm", body: ("GATE-SPEC " + ({id: "rollback-dm", steps: [{tool: "mcp__conversation__reply", input: {body: "rollback answer", reason: "asked"}}], final: "done"} | tojson))}')"
  dm="$(console POST "/v1/agents/${agent}/dm/messages" "$body")"
  replies=0
  for _ in $(seq 1 60); do
    replies="$(console GET "/v1/agents/${agent}/dm/topics/$(jq -r .topic_id <<<"$dm")" |
      jq --argjson m "$dm" '[.messages[] | select(.id == $m.id) | .turns[] | select(.state == "ended" and .answer != null)] | length')"
    [ "$replies" = 0 ] || break
    sleep 2
  done
  [ "$replies" = 1 ] || fail "a DM sent after the rollback has ${replies} answers, not one"
  echo "a DM sent after the rollback was answered by ${FROM_RELEASE}"
  pass

  # The api looks at every booked deletion as it starts on a database server
  # that was started again. Its volume outlasts the container alone.
  step "${FROM_RELEASE} starts once the database server was started again"
  server_since="$(turn_sql 'SELECT pg_postmaster_start_time()')"
  k exec deploy/postgres -- sh -c 'kill -INT "$(head -n 1 /var/lib/postgresql/data/postmaster.pid)"'
  for _ in $(seq 1 60); do
    sleep 2
    server_now="$(turn_sql 'SELECT pg_postmaster_start_time()' 2>/dev/null || true)"
    [ -z "$server_now" ] || [ "$server_now" = "$server_since" ] || break
  done
  [ -n "$server_now" ] && [ "$server_now" != "$server_since" ] || fail "the database server was not started again"
  k rollout restart "deploy/${fullname}-api"
  k rollout status "deploy/${fullname}-api" --timeout=600s || fail "${FROM_RELEASE}'s api is not ready on the database started again"
  open_api
  unused_booked "after the rollback and the database server's start"
  pass
  exit 0
fi

# A helm upgrade that rolls api, scheduler and reconciler: upgrade-check says
# proceed; the hooks ran in order (upgrade-check, then migrate, then the new
# Pods); S1 still waits on the same request in the same worker Pod; S2 resumes
# from the checkpoint it paused with and runs turn 2; the events each session
# had are still its first events.
step upgrade
snapshot_pods before-upgrade
[ "$(marker api)" = unset ] || fail "the marker is on the api before the upgrade"
# Values an installation of an earlier chart may carry: a codexSandbox block,
# which this chart does not read. The upgrade goes through with it left in.
jq '. + {codexSandbox: {enabled: true, provider: "installer", installer: {kubeletDir: "/var/lib/kubelet", nodeSelector: {}, tolerations: []}}}' \
  "$work/release-values.json" >"$work/codex-values.json"
# shellcheck disable=SC2086
helm upgrade "$RELEASE" "$root/deploy/helm/werft" --namespace "$NAMESPACE" \
  -f "$work/codex-values.json" \
  --set api.extraEnv.WERFT_UPGRADE_TEST=1 \
  --set scheduler.extraEnv.WERFT_UPGRADE_TEST=1 \
  --set reconciler.extraEnv.WERFT_UPGRADE_TEST=1 \
  ${UPGRADE_EXTRA_ARGS:-} --wait --timeout 10m
rollout
helm history "$RELEASE" --namespace "$NAMESPACE"
[ "$(helm status "$RELEASE" --namespace "$NAMESPACE" -o json | jq .version)" = "$((base + 1))" ] || fail "the upgrade is not revision $((base + 1))"
check_job="$(k get "job/${fullname}-upgrade-check" -o json)" || fail "no upgrade-check Job ran"
migrate_job="$(k get "job/${fullname}-migrate" -o json)" || fail "no migrate Job ran"
verdict="$(k logs "job/${fullname}-upgrade-check" | jq -c 'select(.verdict)')"
echo "upgrade-check: ${verdict}"
echo "$verdict" | jq -e '.verdict == "proceed"' >/dev/null || fail "upgrade-check did not say proceed"
echo "$check_job" | jq -e '.status.succeeded == 1' >/dev/null || fail "the upgrade-check Job did not succeed"
# The chart's lookup of the running scheduler gave the Job the deployed image.
echo "$check_job" | jq -e '[.spec.template.spec.containers[0].env[] | select(.name == "UPGRADE_DEPLOYED_WORKER_IMAGE" or .name == "WORKER_IMAGE") | .value] | length == 2 and .[0] != "" and .[0] == .[1]' >/dev/null ||
  fail "the upgrade-check Job did not get the deployed worker image from the running scheduler"
# And the gateway address it gives its workers. The target keeps it, so S1's
# worker, which holds a slot, does not end and is not listed.
echo "$check_job" | jq -e '[.spec.template.spec.containers[0].env[] | select(.name == "UPGRADE_DEPLOYED_WORKER_GATEWAY_URL" or .name == "WORKER_GATEWAY_URL") | .value] | length == 2 and .[0] != "" and .[0] == .[1]' >/dev/null ||
  fail "the upgrade-check Job did not get the gateway address the running scheduler gives its workers"
echo "$verdict" | jq -e '.affected == []' >/dev/null || fail "upgrade-check listed a session though no worker ends"
echo "$migrate_job" | jq -e '.status.succeeded == 1' >/dev/null || fail "the migrate Job did not succeed"
check_done="$(epoch "$check_job" .status.completionTime)"
migrate_start="$(epoch "$migrate_job" .status.startTime)"
migrate_done="$(epoch "$migrate_job" .status.completionTime)"
echo "upgrade-check done ${check_done}, migrate started ${migrate_start} and done ${migrate_done} (epoch seconds)"
[ "$check_done" -le "$migrate_start" ] || fail "migrate started before upgrade-check finished"
snapshot_pods after-upgrade
for component in api scheduler reconciler; do
  [ "$(marker "$component")" = 1 ] || fail "the ${component} Deployment did not roll to the new values"
  first_new="$(k get pods -l "app.kubernetes.io/component=${component}" -o json |
    jq -r --rawfile old "$work/pods-${component}-before-upgrade" \
      '[.items[] | select(("pod/" + .metadata.name) as $n | ($old | split("\n") | index($n)) == null)
        | .metadata.creationTimestamp | fromdateiso8601] | min // empty')"
  [ -n "$first_new" ] || fail "no new ${component} Pod after the upgrade"
  echo "${component}: first new Pod created ${first_new}"
  [ "$migrate_done" -le "$first_new" ] || fail "a new ${component} Pod was created before migrate finished"
done
# An install from before worker.namespace stays where it was: the upgrade
# gives the scheduler the release namespace, nothing to move out of, and no
# namespace of the workers' own.
[ "$(kind_worker_namespace)" = "$NAMESPACE" ] ||
  fail "the upgrade moved the workers to '$(kind_worker_namespace)'"
[ -z "$(k get "deploy/${fullname}-scheduler" -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="EXECUTION_K8S_PREVIOUS_NAMESPACE")].value}')" ] ||
  fail "the upgrade started a move out of the release namespace"
[ -z "$(kubectl get namespace "${NAMESPACE}-workers" -o name --ignore-not-found)" ] ||
  fail "the upgrade made a namespace ${NAMESPACE}-workers"
open_api
[ "$(get "/v1/sessions/${s1}" | jq -r .status)" = needs_input ] || fail "S1 no longer waits for input"
request_now="$(get "/v1/sessions/${s1}/pending-requests" | jq -r '.items[0].request_id')"
[ "$request_now" = "$request_before" ] || fail "S1 waits on ${request_now}, not ${request_before}"
[ "$(worker_pods "$s1")" = "$worker_before" ] || fail "S1's worker Pod changed: $(worker_pods "$s1")"
echo "S1 still waits on ${request_now} in ${worker_before}"
prefix_kept "$s1" "$work/ids-s1-before"
prefix_kept "$s2" "$work/ids-s2-before"
resumed="$(post "/v1/sessions/${s2}/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/${s2}" | jq .revision)" '{expected_revision: $r}')")"
settle_receipt "$(echo "$resumed" | jq -r .receipt_id)" resume
wait_session "active" '.admission_state == "active"' "$s2"
restored="$(get "/v1/receipts/$(echo "$resumed" | jq -r .receipt_id)" | jq '.result.checkpoint_revision')"
echo "S2 resumed from checkpoint revision ${restored}, paused at ${checkpoint_before}"
[ "$restored" = "$checkpoint_before" ] || fail "S2 resumed from revision ${restored}, not the ${checkpoint_before} it paused at"
post "/v1/sessions/${s2}/messages" "$(jq -nc --arg m 'GATE-SPEC {"id":"upgrade-second","steps":[],"final":"turn two done"}' '{message: $m}')" >/dev/null
wait_turn "$s2" 2
# The turn's own checkpoint comes after the turn completes.
wait_session "a checkpoint newer than the paused one" \
  ".durability.checkpoint_revision > ${checkpoint_before} and .durability.last_checkpointed_turn_id == .durability.last_completed_turn_id" "$s2"
get "/v1/sessions/${s2}" | jq -c '.durability | {checkpoint_revision, last_completed_turn_id, last_checkpointed_turn_id, checkpoint_fallback_revision}'
# Matched in the raw stream, whatever shape the event has.
curl -sSN --max-time 4 "http://127.0.0.1:${API_PORT}/v1/sessions/${s2}/events" -H @"$auth" 2>/dev/null >"$work/s2-after-resume.sse" || true
# Without the second turn's own text the file could be empty or a failed read,
# and the absence check below would pass on it.
grep -q 'turn two done' "$work/s2-after-resume.sse" || fail "S2's stream has no text of turn 2"
! grep -E 'checkpoint_restore_failed|checkpoint_restore_fallback|checkpoint_objects_lost|context_gap_detected' "$work/s2-after-resume.sse" ||
  fail "S2's restore from the pause's checkpoint reported a failure"
echo "turn 2 of S2 completed on the new release from the paused checkpoint; no restore failure event"
event_ids "$s1" >"$work/ids-s1-mid"
event_ids "$s2" >"$work/ids-s2-mid"
pass

# helm rollback to the first revision: no hook ran; the old Deployments are
# back; S1 is still waiting, is answered and completes; S2 runs a third turn.
step rollback
check_uid="$(echo "$check_job" | jq -r .metadata.uid)"
migrate_uid="$(echo "$migrate_job" | jq -r .metadata.uid)"
# S2 goes through the rollback paused, as it went through the upgrade: with a
# second worker holding a CPU the rollout's surge Pod has no room on a
# runner-sized node and the rollback never finishes.
paused="$(post "/v1/sessions/${s2}/pause" "$(jq -nc --argjson r "$(get "/v1/sessions/${s2}" | jq .revision)" '{expected_revision: $r, reason: "rollback test"}')")"
settle_receipt "$(echo "$paused" | jq -r .receipt_id)" pause
wait_session "paused" '.admission_state == "paused"' "$s2"
checkpoint_mid="$(get "/v1/sessions/${s2}" | jq '.durability.checkpoint_revision')"
echo "S2 paused again at checkpoint revision ${checkpoint_mid}"
helm rollback "$RELEASE" "$base" --namespace "$NAMESPACE" --wait --timeout 10m
rollout
helm history "$RELEASE" --namespace "$NAMESPACE"
[ "$(helm status "$RELEASE" --namespace "$NAMESPACE" -o json | jq .version)" = "$((base + 2))" ] || fail "the rollback is not revision $((base + 2))"
[ "$(k get "job/${fullname}-upgrade-check" -o jsonpath='{.metadata.uid}')" = "$check_uid" ] &&
  [ "$(k get "job/${fullname}-migrate" -o jsonpath='{.metadata.uid}')" = "$migrate_uid" ] ||
  fail "a hook Job was created by the rollback"
for component in api scheduler reconciler; do
  [ "$(marker "$component")" = unset ] || fail "the ${component} Deployment kept the upgrade's values"
done
echo "rollback ran no hook; api, scheduler and reconciler are back on the first revision's values"
open_api
[ "$(get "/v1/sessions/${s1}" | jq -r .status)" = needs_input ] || fail "S1 no longer waits for input after the rollback"
[ "$(get "/v1/sessions/${s1}/pending-requests" | jq -r '.items[0].request_id')" = "$request_before" ] ||
  fail "S1's pending request changed across the rollback"
[ "$(worker_pods "$s1")" = "$worker_before" ] || fail "S1's worker Pod changed: $(worker_pods "$s1")"
prefix_kept "$s1" "$work/ids-s1-mid"
prefix_kept "$s2" "$work/ids-s2-mid"
post "/v1/sessions/${s1}/answers" "$(jq -nc --arg r "$request_before" '{request_id: $r, kind: "permission", action: "allow"}')" >/dev/null
wait_turn "$s1" 1
echo "S1 answered after the upgrade and the rollback; turn 1 completed"
resumed="$(post "/v1/sessions/${s2}/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/${s2}" | jq .revision)" '{expected_revision: $r}')")"
settle_receipt "$(echo "$resumed" | jq -r .receipt_id)" resume
wait_session "active" '.admission_state == "active"' "$s2"
restored="$(get "/v1/receipts/$(echo "$resumed" | jq -r .receipt_id)" | jq '.result.checkpoint_revision')"
echo "S2 resumed on the rolled-back release from checkpoint revision ${restored}, paused at ${checkpoint_mid}"
[ "$restored" = "$checkpoint_mid" ] || fail "S2 resumed from revision ${restored}, not the ${checkpoint_mid} it paused at"
post "/v1/sessions/${s2}/messages" "$(jq -nc --arg m 'GATE-SPEC {"id":"upgrade-third","steps":[],"final":"turn three done"}' '{message: $m}')" >/dev/null
wait_turn "$s2" 3
echo "S2 ran turn 3 on the rolled-back release"
for sid in "$s1" "$s2"; do
  reported="$(get "/v1/sessions/${sid}/usage" | jq .cost.reported_turn_count)"
  echo "${sid}: reported turns ${reported}"
done
[ "$(get "/v1/sessions/${s1}/usage" | jq .cost.reported_turn_count)" = 1 ] || fail "S1's turn was not reported once"
[ "$(get "/v1/sessions/${s2}/usage" | jq .cost.reported_turn_count)" = 3 ] || fail "S2's three turns were not reported once each"
pass

# The images.workers procedure of the upgrade docs, with the chart's own
# files/next-workers.jq: the single-image install goes to a list, then to the
# next list. The release images stand in for packaged ones: B and D are A
# rebuilt with another label (another digest, the same runtime). None is a
# Codex image: the chart refuses to render a list with one.
#
# The single worker image A becomes images.workers [B, A] through
# files/next-workers.jq (B: A rebuilt); S3 waits on A in the same Pod; S2
# resumes on B.
step list
# push <local ref>: the registry digest the cluster pulls it by.
# errexit is off inside $(...): every step returns its failure, or a stale tag
# from an earlier run would pass for the new image.
push() {
  docker push -q "$1" >/dev/null || return
  docker inspect --format '{{index .RepoDigests 0}}' "$1" | sed 's/.*@//'
}
rebuild() {
  printf 'FROM %s\nLABEL werft.kind-rebuild=%s\n' "${image_repo}-worker:dev" "$1" |
    docker build -q -t "${image_repo}-worker:rebuild-$1" - >/dev/null || return
  push "${image_repo}-worker:rebuild-$1"
}
# upgrade_to <values file>: helm upgrade of the checkout's chart over up.sh's
# values; the hook verdict must be proceed with an empty approval list.
upgrade_to() {
  helm upgrade "$RELEASE" "$root/deploy/helm/werft" --namespace "$NAMESPACE" \
    -f "$work/release-values.json" -f "$1" \
    --set-json 'upgrade.approvedSessions=[]' --wait --timeout 10m
  rollout
  verdict="$(k logs "job/${fullname}-upgrade-check" | jq -c 'select(.verdict)')"
  echo "upgrade-check: ${verdict}"
  echo "$verdict" | jq -e '.verdict == "proceed"' >/dev/null || fail "upgrade-check did not say proceed"
}
hook_env() { k get "job/${fullname}-upgrade-check" -o json | jq -r --arg n "$1" '[.spec.template.spec.containers[0].env[] | select(.name == $n) | .value] | first // ""'; }
# same_list <expected WORKER_IMAGES>: api, scheduler and the hook carry it.
same_list() {
  local component
  for component in api scheduler; do
    [ "$(env_of "$component" WORKER_IMAGES)" = "$1" ] || fail "${component} WORKER_IMAGES is $(env_of "$component" WORKER_IMAGES), not $1"
    [ -z "$(env_of "$component" WORKER_IMAGE)" ] || fail "${component} still sets WORKER_IMAGE beside the list"
  done
  [ "$(hook_env WORKER_IMAGES)" = "$1" ] || fail "the upgrade-check Job judged $(hook_env WORKER_IMAGES), not the list that rolled out"
}
rendered() { jq -c '[.images.workers[] | {image: "\(.repository)@\(.digest)", released_at: .releasedAt, runtime} + (if .retracted then {retracted: true} else {} end)]' "$1"; }
# The list as WORKER_IMAGES spells it: the chart's toJson sorts the keys.
as_env() { jq -cS . <<<"$1"; }

# S1 is done but its idle worker still holds memory a runner-sized node needs
# for S3's worker and S2's next one.
pause_session "$s1"
pause_session "$s2"
checkpoint_list="$(get "/v1/sessions/${s2}" | jq '.durability.checkpoint_revision')"
s3="$(new_session '{"id":"list-wait","final":"list turn done","steps":[{"tool":"Write","input":{"file_path":".kube/list.txt","content":"list\n"}}]}')"
wait_session "waiting for input" '.status == "needs_input"' "$s3"
request_s3="$(get "/v1/sessions/${s3}/pending-requests" | jq -r '.items[0].request_id')"
parks_late "$s3"
worker_s3="$(worker_pods "$s3")"
[ "$(echo "$worker_s3" | grep -c .)" = 1 ] || fail "S3 does not have exactly one worker Pod: ${worker_s3}"
echo "S2 paused at checkpoint revision ${checkpoint_list}; S3 ${s3} waits on ${request_s3} in ${worker_s3}"

deployed_values "$work/deployed-single.json"
single_revision="$(helm status "$RELEASE" --namespace "$NAMESPACE" -o json | jq .version)"
digest_a="$(jq -r .images.worker.digest "$work/deployed-single.json")"
[ "$(pod_image "$s3")" = "${image_repo}-worker@${digest_a}" ] || fail "S3 runs $(pod_image "$s3"), not A"
runtime_a="$(runtime_of "${image_repo}-worker:dev")"
digest_b="$(rebuild b)"
digest_d="$(rebuild d)"
for digest in "$digest_a" "$digest_b" "$digest_d"; do
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "an image has no registry digest: '${digest}'"
done
[ "$digest_b" != "$digest_a" ] && [ "$digest_d" != "$digest_b" ] || fail "the rebuilds kept A's digest"
echo "A ${digest_a}, B ${digest_b}, D ${digest_d}"
release_images "$digest_b" 2026-01-02T00:00:00Z >"$work/release-1.json"
next_workers final "$work/deployed-single.json" "$work/release-1.json" \
  "$(jq -n --arg a "$digest_a" --argjson r "$runtime_a" '{($a): {runtime: $r, releasedAt: "2026-01-01T00:00:00Z"}}')" \
  >"$work/workers-1.json"
jq -e --arg a "$digest_a" --arg b "$digest_b" \
  '[.images.workers[].digest] == [$b, $a]' "$work/workers-1.json" >/dev/null ||
  fail "next-workers gave $(jq -c '[.images.workers[].digest]' "$work/workers-1.json") for the first list"
single_image="$(env_of scheduler WORKER_IMAGE)"
upgrade_to "$work/workers-1.json"
list_1="$(as_env "$(rendered "$work/workers-1.json")")"
same_list "$list_1"
[ "$(hook_env UPGRADE_DEPLOYED_WORKER_IMAGE)" = "$single_image" ] && [ -z "$(hook_env UPGRADE_DEPLOYED_WORKER_IMAGES)" ] ||
  fail "the upgrade-check Job did not get the single image deployed before it"
echo "single image ${single_image} -> list ${list_1}"
open_api
[ "$(get "/v1/sessions/${s3}/pending-requests" | jq -r '.items[0].request_id')" = "$request_s3" ] || fail "S3's pending request changed"
[ "$(worker_pods "$s3")" = "$worker_s3" ] || fail "S3's worker Pod changed: $(worker_pods "$s3")"
resumed="$(post "/v1/sessions/${s2}/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/${s2}" | jq .revision)" '{expected_revision: $r}')")"
settle_receipt "$(echo "$resumed" | jq -r .receipt_id)" resume
wait_session "active" '.admission_state == "active"' "$s2"
[ "$(get "/v1/receipts/$(echo "$resumed" | jq -r .receipt_id)" | jq '.result.checkpoint_revision')" = "$checkpoint_list" ] ||
  fail "S2 did not resume from the checkpoint it paused at"
post "/v1/sessions/${s2}/messages" "$(jq -nc --arg m 'GATE-SPEC {"id":"list-fourth","steps":[],"final":"turn four done"}' '{message: $m}')" >/dev/null
wait_turn "$s2" 4
# The compatible rebuild is the newest Claude image: the session moves to it.
[ "$(pod_image "$s2")" = "${image_repo}-worker@${digest_b}" ] || fail "S2 runs $(pod_image "$s2"), not B"
echo "S2 resumed on B and ran turn 4; S3 still waits on A in ${worker_s3}"
paused="$(post "/v1/sessions/${s2}/pause" "$(jq -nc --argjson r "$(get "/v1/sessions/${s2}" | jq .revision)" '{expected_revision: $r, reason: "next list test"}')")"
settle_receipt "$(echo "$paused" | jq -r .receipt_id)" pause
wait_session "paused" '.admission_state == "paused"' "$s2"
checkpoint_next="$(get "/v1/sessions/${s2}" | jq '.durability.checkpoint_revision')"
pass

# The control phase keeps that list, then [D, B] drops A: refused for a
# stale approval alone, the rerun gives the same file, and it proceeds while
# S3's launch on A holds a slot (B restores what A seals); S3 completes on A
# and pauses; S2 (paused on B) and S3 (paused on A) resume on D.
step next-list
deployed_values "$work/deployed-list.json"
next_workers control "$work/deployed-list.json" "$work/release-1.json" '{}' >"$work/control-phase.json"
upgrade_to "$work/control-phase.json"
same_list "$list_1"
[ "$(hook_env UPGRADE_DEPLOYED_WORKER_IMAGES)" = "$list_1" ] || fail "the upgrade-check Job did not get the deployed list"
echo "the control phase kept the list"
deployed_values "$work/deployed-list.json"
release_images "$digest_d" 2026-01-03T00:00:00Z >"$work/release-2.json"
next_workers final "$work/deployed-list.json" "$work/release-2.json" '{}' >"$work/workers-2.json"
jq -e --arg b "$digest_b" --arg d "$digest_d" \
  '[.images.workers[].digest] == [$d, $b]' "$work/workers-2.json" >/dev/null ||
  fail "next-workers gave $(jq -c '[.images.workers[].digest]' "$work/workers-2.json") for the next list"
# S3 launched on A before any runtime was declared for it, so its launch
# record has none. The list declares A's runtime, under which B (A rebuilt)
# restores what A seals: dropping A goes ahead while that launch holds a
# slot. A stale approval is refused first, which a check that still held
# S3's slot against A would refuse before reaching the approvals.
if helm upgrade "$RELEASE" "$root/deploy/helm/werft" --namespace "$NAMESPACE" \
  -f "$work/release-values.json" -f "$work/workers-2.json" \
  --set-json 'upgrade.approvedSessions=["stale-approval"]' --wait --timeout 10m; then
  fail "dropping A passed with a stale approval"
fi
verdict="$(k logs "job/${fullname}-upgrade-check" | jq -c 'select(.verdict)')"
echo "upgrade-check: ${verdict}"
echo "$verdict" | jq -e '.verdict == "refused" and (.reason | endswith("no longer affected: stale-approval"))' >/dev/null ||
  fail "dropping A was not refused for the stale approval alone"
# The failed revision is not the deployed one: the procedure gives the same file.
deployed_values "$work/deployed-retry.json"
next_workers final "$work/deployed-retry.json" "$work/release-2.json" '{}' >"$work/workers-2-retry.json"
cmp -s "$work/workers-2.json" "$work/workers-2-retry.json" || fail "the rerun after the refusal gave another list"
upgrade_to "$work/workers-2.json"
list_2="$(as_env "$(rendered "$work/workers-2.json")")"
same_list "$list_2"
[ "$(hook_env UPGRADE_DEPLOYED_WORKER_IMAGES)" = "$list_1" ] || fail "the upgrade-check Job did not get the list deployed before it"
echo "list -> next list ${list_2}, S3's launch on A holding a slot"
open_api
# A left the list, but the worker started on it finishes its turn there.
[ "$(worker_pods "$s3")" = "$worker_s3" ] || fail "S3's worker Pod changed: $(worker_pods "$s3")"
[ "$(pod_image "$s3")" = "${image_repo}-worker@${digest_a}" ] || fail "S3 runs $(pod_image "$s3"), not A"
post "/v1/sessions/${s3}/answers" "$(jq -nc --arg r "$request_s3" '{request_id: $r, kind: "permission", action: "allow"}')" >/dev/null
wait_turn "$s3" 1
pause_session "$s3"
checkpoint_s3="$(get "/v1/sessions/${s3}" | jq '.durability.checkpoint_revision')"
echo "S3 completed on A after A left the list and paused"
resumed="$(post "/v1/sessions/${s2}/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/${s2}" | jq .revision)" '{expected_revision: $r}')")"
settle_receipt "$(echo "$resumed" | jq -r .receipt_id)" resume
wait_session "active" '.admission_state == "active"' "$s2"
[ "$(get "/v1/receipts/$(echo "$resumed" | jq -r .receipt_id)" | jq '.result.checkpoint_revision')" = "$checkpoint_next" ] ||
  fail "S2 did not resume from the checkpoint it paused at on B"
post "/v1/sessions/${s2}/messages" "$(jq -nc --arg m 'GATE-SPEC {"id":"list-fifth","steps":[],"final":"turn five done"}' '{message: $m}')" >/dev/null
wait_turn "$s2" 5
[ "$(pod_image "$s2")" = "${image_repo}-worker@${digest_d}" ] || fail "S2 runs $(pod_image "$s2"), not D"
# What A sealed for S3 restores on D, though A left the list.
resumed="$(post "/v1/sessions/${s3}/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/${s3}" | jq .revision)" '{expected_revision: $r}')")"
settle_receipt "$(echo "$resumed" | jq -r .receipt_id)" resume
wait_session "active" '.admission_state == "active"' "$s3"
[ "$(get "/v1/receipts/$(echo "$resumed" | jq -r .receipt_id)" | jq '.result.checkpoint_revision')" = "$checkpoint_s3" ] ||
  fail "S3 did not resume from the checkpoint it paused at on A"
post "/v1/sessions/${s3}/messages" "$(jq -nc --arg m 'GATE-SPEC {"id":"list-s3-second","steps":[],"final":"S3 turn two done"}' '{message: $m}')" >/dev/null
wait_turn "$s3" 2
[ "$(pod_image "$s3")" = "${image_repo}-worker@${digest_d}" ] || fail "S3 runs $(pod_image "$s3"), not D"
echo "S2 resumed on D from B and ran turn 5; S3 resumed on D from A and ran turn 2"
[ "$(get "/v1/sessions/${s2}/usage" | jq .cost.reported_turn_count)" = 5 ] || fail "S2's five turns were not reported once each"
[ "$(get "/v1/sessions/${s3}/usage" | jq .cost.reported_turn_count)" = 2 ] || fail "S3's two turns were not reported once each"
pass

# helm rollback from that list to the single image A: no hook ran; api and
# scheduler are back on WORKER_IMAGE; S2 (paused on D) resumes on A and a new
# S4 launches on A; then a list that keeps A: S4's worker, started before it,
# runs turn 2 in the same Pod.
step list-rollback
# launch_images <sid>: the image of each of its launches, oldest first.
launch_images() {
  k exec deploy/postgres -- psql -U postgres -d sessions -Atc \
    "SELECT coalesce(image, '') FROM worker_launches WHERE session_id = '$1' ORDER BY generation"
}
pause_session "$s2"
pause_session "$s3"
checkpoint_rollback="$(get "/v1/sessions/${s2}" | jq '.durability.checkpoint_revision')"
check_uid="$(k get "job/${fullname}-upgrade-check" -o jsonpath='{.metadata.uid}')"
# No hook judges a rollback: the docs' direct check, from a list deployment
# (the running scheduler's WORKER_IMAGES), against the target revision's image.
# The api Pod of a list carries WORKER_IMAGES itself, which the check refuses
# beside a single target image.
direct="$(k exec "deploy/${fullname}-api" -- env -u WORKER_IMAGES \
  UPGRADE_DEPLOYED_WORKER_IMAGES="$(env_of scheduler WORKER_IMAGES)" \
  UPGRADE_DEPLOYED_WORKER_GATEWAY_URL="$(env_of scheduler WORKER_GATEWAY_URL)" \
  WORKER_GATEWAY_URL="$(env_of scheduler WORKER_GATEWAY_URL)" \
  WORKER_IMAGE="$single_image" WORKER_IMAGE_RUNTIME="$runtime_a" \
  bun run apps/control-host/src/cli/upgrade-check.ts 2>&1 | jq -c 'select(.verdict?)' 2>/dev/null || true)"
echo "direct check before the rollback: ${direct}"
echo "$direct" | jq -e '.verdict == "proceed" and .affected == []' >/dev/null ||
  fail "the direct check from the list to A did not say proceed"
helm rollback "$RELEASE" "$single_revision" --namespace "$NAMESPACE" --wait --timeout 10m
rollout
helm history "$RELEASE" --namespace "$NAMESPACE"
[ "$(k get "job/${fullname}-upgrade-check" -o jsonpath='{.metadata.uid}')" = "$check_uid" ] ||
  fail "a hook Job was created by the rollback"
# A single-image install gives the image to the scheduler only.
[ "$(env_of scheduler WORKER_IMAGE)" = "$single_image" ] ||
  fail "scheduler WORKER_IMAGE is '$(env_of scheduler WORKER_IMAGE)', not ${single_image}"
for component in api scheduler; do
  [ -z "$(env_of "$component" WORKER_IMAGES)" ] || fail "${component} still sets WORKER_IMAGES after the rollback"
done
echo "rollback to revision ${single_revision} ran no hook; the scheduler is back on ${single_image}, no WORKER_IMAGES left"
open_api
s4="$(new_session '{"id":"rollback-new","steps":[],"final":"rollback turn one done"}')"
wait_turn "$s4" 1
worker_s4="$(worker_pods "$s4")"
[ "$(echo "$worker_s4" | grep -c .)" = 1 ] || fail "S4 does not have exactly one worker Pod: ${worker_s4}"
[ "$(pod_image "$s4")" = "$single_image" ] || fail "S4 runs $(pod_image "$s4"), not A"
[ "$(launch_images "$s4")" = "$single_image" ] || fail "S4's launches are $(launch_images "$s4" | tr '\n' ' '), not one on A"
echo "S4 ${s4} launched on A after the rollback and idles in ${worker_s4}"
resumed="$(post "/v1/sessions/${s2}/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/${s2}" | jq .revision)" '{expected_revision: $r}')")"
settle_receipt "$(echo "$resumed" | jq -r .receipt_id)" resume
wait_session "active" '.admission_state == "active"' "$s2"
[ "$(get "/v1/receipts/$(echo "$resumed" | jq -r .receipt_id)" | jq '.result.checkpoint_revision')" = "$checkpoint_rollback" ] ||
  fail "S2 did not resume from the checkpoint it paused at on D"
post "/v1/sessions/${s2}/messages" "$(jq -nc --arg m 'GATE-SPEC {"id":"rollback-sixth","steps":[],"final":"turn six done"}' '{message: $m}')" >/dev/null
wait_turn "$s2" 6
[ "$(pod_image "$s2")" = "$single_image" ] || fail "S2 runs $(pod_image "$s2"), not A"
[ "$(launch_images "$s2" | tail -n 1)" = "$single_image" ] || fail "S2's newest launch is not on A"
echo "S2 resumed on A from D after the rollback and ran turn 6"
# S4's idle worker is the one the next upgrade carries; S2's would leave the
# rollout's surge Pod no room on a runner-sized node.
pause_session "$s2"

deployed_values "$work/deployed-rolled-back.json"
[ "$(jq -r .images.worker.digest "$work/deployed-rolled-back.json")" = "$digest_a" ] ||
  fail "the deployed revision after the rollback is not the single image A"
release_images "$digest_a" 2026-01-01T00:00:00Z >"$work/release-same.json"
next_workers final "$work/deployed-rolled-back.json" "$work/release-same.json" \
  "$(jq -n --arg a "$digest_a" --argjson r "$runtime_a" '{($a): {runtime: $r, releasedAt: "2026-01-01T00:00:00Z"}}')" \
  >"$work/workers-same.json"
jq -e --arg a "$digest_a" '[.images.workers[].digest] == [$a]' "$work/workers-same.json" >/dev/null ||
  fail "next-workers gave $(jq -c '[.images.workers[].digest]' "$work/workers-same.json") for the list that keeps A"
follow_logs keep-a api egress-proxy
upgrade_to "$work/workers-same.json"
list_same="$(as_env "$(rendered "$work/workers-same.json")")"
same_list "$list_same"
[ "$(hook_env UPGRADE_DEPLOYED_WORKER_IMAGE)" = "$single_image" ] && [ -z "$(hook_env UPGRADE_DEPLOYED_WORKER_IMAGES)" ] ||
  fail "the upgrade-check Job did not get the single image the rollback deployed"
echo "single image ${single_image} -> list ${list_same}"
open_api
[ "$(worker_pods "$s4")" = "$worker_s4" ] || fail "S4's worker Pod changed: $(worker_pods "$s4")"
post "/v1/sessions/${s4}/messages" "$(jq -nc --arg m 'GATE-SPEC {"id":"rollback-new-second","steps":[],"final":"S4 turn two done"}' '{message: $m}')" >/dev/null
wait_turn "$s4" 2
[ "$(worker_pods "$s4")" = "$worker_s4" ] || fail "S4 ran turn 2 in another Pod: $(worker_pods "$s4")"
[ "$(launch_images "$s4")" = "$single_image" ] || fail "S4's launches are $(launch_images "$s4" | tr '\n' ' '), not the one on A"
echo "S4's worker, started on the single image, ran turn 2 in ${worker_s4} after the list upgrade"
show_followed
echo "-- what S4's worker met at the gateway during the rollout"
k logs "$worker_s4" --tail=60 | grep -E 'worker\.(gateway|failed|stopping)' || true
[ "$(get "/v1/sessions/${s2}/usage" | jq .cost.reported_turn_count)" = 6 ] || fail "S2's six turns were not reported once each"
[ "$(get "/v1/sessions/${s4}/usage" | jq .cost.reported_turn_count)" = 2 ] || fail "S4's two turns were not reported once each"
pass

# A restored database, started without the api: until the api has carried out
# the recorded deletions on it, slack, scheduler and reconciler run no pass,
# and no probe restarts them for it. The row the api leaves is what a restore
# makes stale; a Slack message waiting to be sent is what may not go out.
# Last, as the workers lose their api.
step restored
roles="slack scheduler reconciler"
sql() { k exec deploy/postgres -- psql -U postgres -d sessions -v ON_ERROR_STOP=1 -qAtc "$1"; }
role_status() { k exec "deploy/${fullname}-$1" -- cat "/tmp/$1-status.json"; }
restarts() {
  k get pods -l "app.kubernetes.io/component in (${roles// /,})" -o json |
    jq '[.items[].status.containerStatuses[]?.restartCount] | add'
}
api_replicas="$(k get "deploy/${fullname}-api" -o jsonpath='{.spec.replicas}')"
for component in api $roles; do k scale "deploy/${fullname}-${component}" --replicas=0; done
for component in api $roles; do
  k wait --for=delete pod -l "app.kubernetes.io/component=${component}" --timeout=180s
done
[ "$(sql "UPDATE deletion_replay SET served_by = 'the backed up server' RETURNING 1")" = 1 ] ||
  fail "the api had not said that the recorded deletions were carried out"
sql "SET session_replication_role = replica;
  INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key)
  SELECT gen_random_uuid(), id, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'reply', 'C0RESTORED', '', '{\"text\":\"deleted since the backup\"}', 'kind-restored'
  FROM workspaces LIMIT 1"
unsent="SELECT count(*) FROM slack_outbox WHERE dedupe_key = 'kind-restored' AND status = 'pending' AND attempts = 0 AND claim_token IS NULL"
for component in $roles; do k scale "deploy/${fullname}-${component}" --replicas=1; done
for component in $roles; do
  for _ in $(seq 1 60); do
    waiting="$(role_status "$component" 2>/dev/null | jq -r '.waiting.since // empty' || true)"
    [ -z "$waiting" ] || break
    sleep 2
  done
  [ -n "$waiting" ] || fail "${component} does not wait for the api: $(role_status "$component")"
done
# Past the 100 s a startup probe of slack and reconciler allows.
sleep 130
for component in $roles; do
  status="$(role_status "$component")"
  echo "${component}: $(jq -c '{passes, waiting}' <<<"$status")"
  jq -e '.passes == 0 and .waiting != null' <<<"$status" >/dev/null || fail "${component} ran a pass before the api"
  if reason="$(k exec "deploy/${fullname}-${component}" -- bun run apps/control-host/src/main.ts "$component" --health 2>&1)"; then
    fail "${component} says it is healthy while it waits"
  fi
  grep -qF "waiting for the api to carry out the recorded deletions" <<<"$reason" || fail "${component} does not say why: ${reason}"
done
[ "$(restarts)" = 0 ] || fail "a role was restarted while it waited"
[ "$(sql "$unsent")" = 1 ] || fail "the slack role took up a message before the api"
k scale "deploy/${fullname}-api" --replicas="$api_replicas"
rollout
k rollout status "deploy/${fullname}-slack" --timeout=600s
for _ in $(seq 1 30); do [ "$(sql "$unsent")" = 0 ] && break; sleep 2; done
[ "$(sql "$unsent")" = 0 ] || fail "the slack role did not go on after the api"
echo "the three waited 130 s without a restart and went on once the api was ready"
# An api that goes away again does not stop them.
k scale "deploy/${fullname}-api" --replicas=0
k wait --for=delete pod -l app.kubernetes.io/component=api --timeout=180s
for component in $roles; do role_status "$component" | jq .passes >"$work/passes-${component}"; done
sleep 30
for component in $roles; do
  status="$(role_status "$component")"
  jq -e --argjson before "$(cat "$work/passes-${component}")" '.passes > $before and .waiting == null' <<<"$status" >/dev/null ||
    fail "${component} stopped with the api: ${status}"
done
k scale "deploy/${fullname}-api" --replicas="$api_replicas"
k rollout status "deploy/${fullname}-api" --timeout=600s
[ "$(restarts)" = 0 ] || fail "a role was restarted while the api was away"
pass

echo
echo "k8s-upgrade: every step passed"
