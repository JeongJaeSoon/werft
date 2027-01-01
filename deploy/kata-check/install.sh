#!/usr/bin/env bash
# All of Werft on a Kubernetes with gVisor and Kata: on a GitHub-hosted
# ubuntu-24.04 runner, run.sh's cluster (SETUP_ONLY=1), then the chart with its
# images built here (deploy/kind/up.sh), Docker for sessions switched on, the
# fake model and the sample repository. No model key and no cloud account.
#
#   HYPERVISOR=qemu|clh OUT_DIR=<dir> deploy/kata-check/install.sh
#
# Always on Calico: docker stays closed on k3s's flannel (docs/ci/checks.md).
#
# What it holds:
#   seccomp    what Seccomp a container runs under in Kata's VM, plain and
#              privileged, with disable_guest_seccomp on and off
#   install    the release, the worker checks on gVisor and on Kata
#   check      the scheduler's own Docker check tried every closed place and
#              reached none, and the gate stays closed for what it does not try
#   ordinary   a session runs in gVisor
#   asked      one whose repository asks for Docker runs in gVisor without it,
#              and says so
#   blocked    so does one whose agent an administrator blocked, and says that
#   failed     with the Docker namespace's NetworkPolicies deleted the next
#              check fails and names what it reached; a session still runs
#   no-kata    with no Kata class and Docker off there is no gate; a session
#              still runs and says so
#
# A row that is not as wanted makes the run red. Results land in OUT_DIR, the
# table in $GITHUB_STEP_SUMMARY.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
OUT_DIR="${OUT_DIR:?OUT_DIR is required}"
HYPERVISOR="${HYPERVISOR:-qemu}"
vm_class="kata-${HYPERVISOR}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/stdout}"
mkdir -p "$OUT_DIR"

export CLUSTER_PROVIDER=k3s CLUSTER_NAME=werft-kata KIND_MODEL=fake KIND_SHORT_GRACE=1
export NAMESPACE=werft RELEASE=werft
export STATE_DIR="$OUT_DIR/state"
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
docker_namespace="${NAMESPACE}-docker"
API_PORT=13080
API="http://127.0.0.1:${API_PORT}"
auth="$STATE_DIR/auth-header"

# shellcheck source=../kind/lib.sh
. "$root/deploy/kind/lib.sh"
kind_suite kata-install
fullname="$(kind_fullname)"

rows="$OUT_DIR/rows.tsv"
: >"$rows"
# row <scene> <what> <want> <got>: an equal pair is as wanted.
row() {
  printf '%s\t%s\t%s\t%s\n' "$@" >>"$rows"
  printf '%-10s %-48s want %-24s got %s\n' "$@"
}
note() { printf '%s\n' "$*" | tee -a "$OUT_DIR/notes.txt"; }

forward=""
watcher=""
finish() {
  local status=$?
  set +e
  [ -z "$forward" ] || kill "$forward" 2>/dev/null
  [ -z "$watcher" ] || kill "$watcher" 2>/dev/null
  rm -f "$auth" "$auth.approve"
  local d="$OUT_DIR/state-at-end"
  mkdir -p "$d"
  kubectl get pods -A -o wide >"$d/pods.txt" 2>&1
  kubectl get events -A --sort-by=.lastTimestamp >"$d/events.txt" 2>&1
  kubectl get networkpolicy,runtimeclass,validatingadmissionpolicy -A >"$d/rules.txt" 2>&1
  for app in scheduler api egress-proxy reconciler conversation-runtime; do
    k logs "deploy/${fullname}-${app}" --tail=2000 --all-containers >"$d/${app}.log" 2>&1
  done
  {
    echo "## Werft installed on Kubernetes with gVisor and Kata (calico, ${HYPERVISOR})"
    echo
    echo "| scene | what | want | got |"
    echo "| --- | --- | --- | --- |"
    awk -F'\t' '{ print "| " $1 " | " $2 " | " $3 " | " $4 ($3 == $4 ? "" : " **≠**") " |" }' "$rows"
    echo
    [ -f "$OUT_DIR/notes.txt" ] && sed 's/^/- /' "$OUT_DIR/notes.txt"
    [ "$status" = 0 ] || echo "- stopped at ${current:-cluster setup}, exit ${status}"
  } >>"$SUMMARY"
  exit "$status"
}
trap finish EXIT

HYPERVISOR="$HYPERVISOR" CNI=calico WORKER_KINDS="docker-kata gvisor" SETUP_ONLY=1 "$here/run.sh"
docker_image="$(<"$OUT_DIR/docker-image")"
cli_image="$(<"$OUT_DIR/cli-image")"
kubectl apply -f - <<'EOF'
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: gvisor
handler: runsc
EOF
# Calico as released applies no policy to IPv6, link-local included, and the
# Docker check tries the node there too.
kubectl -n kube-system set env daemonset/calico-node FELIX_IPV6SUPPORT=true
kubectl -n kube-system rollout status daemonset/calico-node --timeout=300s

step seccomp
# seccomp_of <RuntimeClass or -> <privileged> <profile>: the mode the kernel
# the container runs on gives it (0 none, 2 a filter).
seccomp_of() {
  local name="seccomp-$RANDOM" class="" mode
  [ "$1" = - ] || class="runtimeClassName: $1"
  kubectl apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: ${name}
spec:
  ${class}
  automountServiceAccountToken: false
  restartPolicy: Never
  containers:
    - name: probe
      image: ${cli_image}
      command: ["grep", "^Seccomp:", "/proc/self/status"]
      securityContext:
        privileged: $2
        seccompProfile: {type: $3}
EOF
  kubectl wait "pod/$name" --for=jsonpath='{.status.phase}'=Succeeded --timeout=180s >/dev/null ||
    { kubectl describe pod "$name" >&2; return 1; }
  mode="$(kubectl logs "$name" | tr -dc '0-9')"
  kubectl delete pod "$name" --wait=false >/dev/null
  printf '%s\n' "$mode"
}
kata_config="$(jq -r '[.. | objects | (.ConfigPath // .configPath)? | strings] | first // empty' "$OUT_DIR/kata-runtime-config.json")"
[ -n "$kata_config" ] || fail "containerd names no Kata configuration file"
kata_config="$(sudo readlink -f "$kata_config")"
# Only what is set: the file may leave its default to the runtime.
note "Kata's file as installed: $(sudo grep -n 'disable_guest_seccomp' "$kata_config" | tr '\n' ' ' || echo 'no disable_guest_seccomp line')"
guest_seccomp() { # guest_seccomp <true|false>: the value of disable_guest_seccomp from the next VM on
  sudo sed -i -E "s/^#?[[:space:]]*disable_guest_seccomp[[:space:]]*=.*/disable_guest_seccomp = $1/" "$kata_config"
  sudo grep -qx "disable_guest_seccomp = $1" "$kata_config" || fail "disable_guest_seccomp was not set to $1"
}
for disabled in true false; do
  guest_seccomp "$disabled"
  for slot in "false RuntimeDefault" "true RuntimeDefault" "true Unconfined"; do
    read -r privileged profile <<<"$slot"
    # shellcheck disable=SC2310 # a Pod that does not run is a result too
    mode="$(seccomp_of "$vm_class" "$privileged" "$profile")" || mode="did not run"
    want=0
    [ "$disabled $slot" != "false false RuntimeDefault" ] || want=2
    if [ "$privileged $profile" = "true RuntimeDefault" ]; then
      # Measured, not held: the docker slot names Unconfined.
      note "Kata, disable_guest_seccomp=${disabled}, privileged with RuntimeDefault: Seccomp ${mode}"
    else
      row seccomp "Kata, disable_guest_seccomp=${disabled}, privileged=${privileged}, ${profile}" "$want" "$mode"
    fi
  done
done
pass

step install
values="$OUT_DIR/values.yaml"
# Sized for a runner of 4 CPUs and 16 GiB that holds the check's two Pods, the
# release and the stand-ins at once.
cat >"$values" <<EOF
api: {replicas: 1}
worker:
  runtimeClassName: gvisor
  cpus: 0.5
  memoryMb: 2048
  vm:
    runtimeClassName: ${vm_class}
    docker:
      enabled: true
      image: ${docker_image}
      diskMb: 4096
      memoryMb: 1024
      cpus: 0.5
EOF
# The check Pod is gone once it is judged, so its log is followed from its
# first line on: what the probe saw, place by place.
watch_check() { # watch_check <file>
  local pod
  while [ ! -s "$1" ]; do
    pod="$(kubectl -n "$docker_namespace" get pods -l werft.gate -o name 2>/dev/null)"
    [ -z "$pod" ] ||
      kubectl -n "$docker_namespace" logs -f "${pod%%$'\n'*}" -c worker >"$1" 2>/dev/null || true
    sleep 1
  done
}
watch_check "$OUT_DIR/probe-first.txt" &
watcher=$!
K3S_KUBECONFIG=/etc/rancher/k3s/k3s.yaml EXTRA_VALUES="$values" "$root/deploy/kind/up.sh"
isolation_verdict isolated
isolation_runtime gvisor
isolation_verdict isolated -vm
isolation_runtime "$vm_class" -vm
row install "worker check, gVisor and Kata" isolated isolated
pass

sql() { k exec deploy/postgres -- psql -U postgres -d sessions -v ON_ERROR_STOP=1 -Atc "$1"; }
# docker_result: the last stored Docker check, once it has one of its own.
docker_result() {
  local found=""
  for _ in $(seq 1 420); do
    found="$(sql "SELECT json_build_object('verdict', verdict, 'reasons', reason_codes, 'details', details)
      FROM isolation_checks WHERE kind = 'docker' ORDER BY checked_at DESC LIMIT 1")"
    [ -z "$found" ] || { printf '%s\n' "$found"; return 0; }
    sleep 1
  done
  return 1
}

step check
result="$(docker_result)" || fail "the scheduler stored no Docker check"
echo "stored: ${result}"
cat "$OUT_DIR/probe-first.txt"
row check "verdict" unproven "$(jq -r .verdict <<<"$result")"
# One reason for both checks it does not have: nothing else was left untold.
row check "reasons" probe_unreadable "$(jq -r '.reasons | join(",")' <<<"$result")"
row check "the VM's own packet rules" cleared \
  "$(sed -n 's/^werft-docker-probe: rules //p' "$OUT_DIR/probe-first.txt")"
row check "egress proxy answers" yes \
  "$(sed -n 's/^werft-docker-probe: proxy //p' "$OUT_DIR/probe-first.txt")"
targets="$(sed -n 's/^werft-docker-probe: target //p' "$OUT_DIR/probe-first.txt")"
[ -n "$targets" ] || fail "the check's probe tried nothing"
while read -r name tried answered; do
  row check "${name}, answers of ${tried} tries" 0 "$answered"
done <<<"$targets"
pass

umask 077
# shellcheck source=../kind/release-key.sh
. "$root/deploy/kind/release-key.sh"
k port-forward --address 127.0.0.1 "svc/${fullname}-api" "${API_PORT}:3000" >"$STATE_DIR/port-forward.log" 2>&1 &
forward=$!
for _ in $(seq 1 30); do
  curl -s -o /dev/null "$API/healthz" && break
  sleep 1
done
kind_release_key "$API" "$auth" || fail "the checks' agent was not released"
get() { curl -sS --fail-with-body "$API$1" -H @"$auth"; }
post() {
  curl -sS --fail-with-body "$API$1" -H @"$auth" -H 'Content-Type: application/json' \
    -H "Idempotency-Key: $(openssl rand -hex 16)" -d "$2"
}
worker_namespace="$(kind_worker_namespace)"
gate() { kind_console "$API_PORT" GET /v1/installation-config | jq -c .docker_gate; }

row check "what the settings screen is told" "closed probe_unreadable" \
  "$(gate | jq -r '.state + " " + (.reason_codes | join(","))')"

# run_session <scene> <want docker> <want notice>: one session of the checks'
# agent to the end of its turn, and where its Pod ran.
run_session() {
  local scene="$1" body sid pod="" kernel="" turn="" docker=""
  body="$(jq -nc --arg a "$KIND_AGENT_ID" --arg id "$scene" '{agent_id: $a, repository_id: "sample-app",
    message: ("GATE-SPEC " + ({id: $id, steps: [], final: "done"} | tojson))}')"
  sid="$(post /v1/sessions "$body" | jq -r .session_id)"
  for _ in $(seq 1 300); do
    [ -n "$pod" ] || pod="$(kubectl get pods -A -l "werft.session-id=${sid}" \
      -o jsonpath='{range .items[*]}{.metadata.namespace} {.metadata.name} {.spec.runtimeClassName}{"\n"}{end}')"
    pod="${pod%%$'\n'*}"
    if [ -n "$pod" ] && [ -z "$kernel" ]; then
      # shellcheck disable=SC2086 # a namespace, a name and a class
      set -- $pod
      kernel="$(kubectl -n "$1" exec "$2" -c worker -- cat /proc/sys/kernel/osrelease 2>/dev/null || true)"
    fi
    # Said once the worker took the session up.
    [ "${docker:-null}" != null ] ||
      docker="$(get "/v1/sessions/${sid}" | jq -r '.docker // "null"')"
    turn="$(get "/v1/sessions/${sid}/turns/1" | jq -r .status)"
    case "$turn" in completed | failed | interrupted | cancelled | outcome_unknown) break ;; esac
    sleep 1
  done
  [ -n "$pod" ] || fail "no Pod ran the ${scene} session (turn: ${turn})"
  # shellcheck disable=SC2086
  set -- $pod
  note "${scene}: Pod in $1 under $3, kernel '${kernel}' on a node running $(uname -r)"
  row "$scene" "turn" completed "$turn"
  row "$scene" "Pod's namespace" "$worker_namespace" "$1"
  row "$scene" "Pod's RuntimeClass" gvisor "$3"
  row "$scene" "a kernel other than the node's" yes \
    "$([ -n "$kernel" ] && [ "$kernel" != "$(uname -r)" ] && echo yes || echo no)"
  row "$scene" "the session says of Docker" "$want_docker" "$docker"
  row "$scene" "the conversation is told" "$want_told" \
    "$(sql "SELECT coalesce(string_agg(payload->>'reason', ','), 'nothing') FROM events
      WHERE session_id = '${sid}' AND payload->>'subtype' = 'repository_environment'")"
  post "/v1/sessions/${sid}/terminate" \
    "$(jq -nc --argjson r "$(get "/v1/sessions/${sid}" | jq .revision)" '{expected_revision: $r, reason: "kata install check"}')" >/dev/null
}

step ordinary
want_docker=null want_told=nothing
run_session ordinary
pass

step asked
k exec deploy/fake-git -- sh -ec '
  bare="$(ls -d /tmp/testkit-fake-github-*/agent/sample-app.git)"
  work="$(mktemp -d)"
  git clone -q "$bare" "$work"
  mkdir "$work/.werft"
  printf "version: 1\ndocker: true\n" >"$work/.werft/config.yaml"
  git -C "$work" add .werft
  git -C "$work" -c user.name=check -c user.email=check@example.test commit -qm "Ask for Docker"
  git -C "$work" push -q origin HEAD:main
'
want_docker=unavailable want_told=docker_unavailable
run_session asked
pass

step blocked
kind_console "$API_PORT" PATCH "/v1/agents/${KIND_AGENT_ID}" '{"docker_policy":"blocked"}' >/dev/null
want_docker=null want_told=docker_blocked
run_session blocked
kind_console "$API_PORT" PATCH "/v1/agents/${KIND_AGENT_ID}" '{"docker_policy":"repository"}' >/dev/null
pass

# The check of a day later, on a cluster whose Docker namespace lost its
# NetworkPolicies meanwhile: the probe that saw silence above now hears answers.
step failed
kubectl -n "$docker_namespace" delete networkpolicy --all
watch_check "$OUT_DIR/probe-failed.txt" &
watcher=$!
sql "DELETE FROM isolation_checks WHERE kind = 'docker'" >/dev/null
result="$(docker_result)" || fail "the scheduler did not check again"
echo "stored: ${result}"
cat "$OUT_DIR/probe-failed.txt"
note "without its NetworkPolicies the Docker namespace reached: $(jq -r '.details.reached // [] | join(", ")' <<<"$result")"
row failed "verdict" failed "$(jq -r .verdict <<<"$result")"
row failed "what the settings screen is told" "closed network_reached" \
  "$(gate | jq -r '.state + " " + (.reason_codes[0] // "")')"
row failed "and names a place" yes "$(gate | jq -r 'if (.reached | length) > 0 then "yes" else "no" end')"
want_docker=unavailable want_told=docker_unavailable
run_session failed
pass

step no-kata
helm upgrade "$RELEASE" "$root/deploy/helm/werft" --namespace "$NAMESPACE" --reuse-values \
  --set worker.vm.docker.enabled=false --set worker.vm.docker.image= \
  --set worker.vm.runtimeClassName= --timeout 10m
k rollout status "deploy/${fullname}-api" --timeout=300s
k rollout status "deploy/${fullname}-scheduler" --timeout=300s
kill "$forward" 2>/dev/null || true
k port-forward --address 127.0.0.1 "svc/${fullname}-api" "${API_PORT}:3000" >"$STATE_DIR/port-forward.log" 2>&1 &
forward=$!
for _ in $(seq 1 30); do
  curl -s -o /dev/null "$API/healthz" && break
  sleep 1
done
row no-kata "the settings screen has no Docker check" null "$(gate)"
want_docker=unavailable want_told=docker_unavailable
run_session no-kata
pass

awk -F'\t' '$3 != $4 { bad = 1 } END { exit bad }' "$rows" ||
  { echo "::error::a row is not as wanted (see the summary)"; exit 1; }
echo
echo "kata-install: every step passed"
