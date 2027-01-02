#!/usr/bin/env bash
# What a session costs on gVisor, and whether it works there: the chart on one
# kind cluster (deploy/kind/up.sh) with the fake model, the same sessions first
# on the node's own runtime and then, with worker.runtimeClassName set, on
# gVisor. Run by .github/workflows/gvisor-check.yml on a GitHub-hosted runner.
#
#   OUT_DIR=<dir> [SESSIONS=3] deploy/gvisor-check/run.sh
#
# Each session clones the repository, runs commands, is saved, loses its Pod
# and its volume, and goes on in a new Pod from what was saved. Then the same
# release turns its PodDisruptionBudgets on and a node drain is held to them.
#
# The measures land in OUT_DIR and the table in $GITHUB_STEP_SUMMARY. A session
# that does not come back as it was makes the run red; a slow one does not.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
OUT_DIR="${OUT_DIR:?OUT_DIR is required}"
SESSIONS="${SESSIONS:-3}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/stdout}"
mkdir -p "$OUT_DIR"

# The sha512 published beside the bundle.
GVISOR_RELEASE="20261214.0"
GVISOR_URL="https://storage.googleapis.com/gvisor/releases/release/${GVISOR_RELEASE}/x86_64/gvisor.tar.zstd"
GVISOR_SHA512="0017f87e94d855d103158a2d506933ba9ea047010d3edeaba5c8e93a6813a18c5fdb0e9e6c98b9605d8e8377244a121a9937eb0aec4154b4fa6d3c3bef6c51fb"

export CLUSTER_NAME="${CLUSTER_NAME:-werft-gvisor}" KIND_MODEL=fake KIND_SHORT_GRACE=1
export NAMESPACE=werft RELEASE=werft
export STATE_DIR="${STATE_DIR:-$OUT_DIR/state}"
export KUBECONFIG="$STATE_DIR/kubeconfig"
API_PORT=13080
API="http://127.0.0.1:${API_PORT}"
auth="$STATE_DIR/auth-header"

# shellcheck source=../kind/lib.sh
. "$root/deploy/kind/lib.sh"
kind_suite gvisor-check
fullname="$(kind_fullname)"
kind_claim_cluster
measures="$OUT_DIR/measures.tsv"
: >"$measures"

forward=""
finish() {
  local status=$?
  set +e
  [ -z "$forward" ] || kill "$forward" 2>/dev/null
  rm -f "$auth" "$auth.approve"
  if [ "$status" != 0 ]; then
    kubectl get pods,pvc -A -o wide >&2
    kubectl get events -A --sort-by=.lastTimestamp >&2
    for app in scheduler api egress-proxy; do
      k logs "deploy/${fullname}-${app}" --tail=200 --all-containers >&2
    done
    echo "- stopped at ${current:-cluster setup}, exit ${status}" >>"$SUMMARY"
  fi
  [ -z "$created" ] || [ "${KEEP_CLUSTER:-}" = 1 ] || "$root/deploy/kind/up.sh" down
  exit "$status"
}
trap finish EXIT

step install
"$root/deploy/kind/up.sh"
node="$(kind get nodes --name "$CLUSTER_NAME")"
pass

sql() { k exec deploy/postgres -- psql -U postgres -d sessions -v ON_ERROR_STOP=1 -Atc "$1"; }
worker_namespace="$(kind_worker_namespace)"
kw() { kubectl -n "$worker_namespace" "$@"; }
now_ms() { date +%s%3N; }

umask 077
# shellcheck source=../kind/release-key.sh
. "$root/deploy/kind/release-key.sh"
# An upgrade replaces the api Pod the forward leads to.
forward_api() {
  [ -z "$forward" ] || kill "$forward" 2>/dev/null || true
  k port-forward --address 127.0.0.1 "svc/${fullname}-api" "${API_PORT}:3000" >"$STATE_DIR/port-forward.log" 2>&1 &
  forward=$!
  for _ in $(seq 1 30); do
    curl -s -o /dev/null "$API/healthz" && return 0
    sleep 1
  done
  fail "the api does not answer through its forward"
}
get() { curl -sS --fail-with-body "$API$1" -H @"$auth" "${@:2}"; }
post() {
  curl -sS --fail-with-body "$API$1" -H @"$auth" -H 'Content-Type: application/json' \
    -H "Idempotency-Key: $(openssl rand -hex 16)" -d "$2"
}
wait_turn() { # wait_turn <session> <turn>
  local status=""
  for _ in $(seq 1 1200); do
    status="$(get "/v1/sessions/$1/turns/$2" 2>/dev/null | jq -r .status || true)"
    case "$status" in completed) return 0 ;; failed | interrupted | cancelled | outcome_unknown) break ;; esac
    sleep 0.5
  done
  fail "turn $2 of $1 ended ${status:-nowhere}"
}
pod_of() { kw get pods -l "werft.session-id=$1" --field-selector=status.phase=Running -o 'jsonpath={.items[*].metadata.name}'; }
# In the session's checkout; the image's own folder is the worker's code.
in_pod() { kw exec "$1" -c worker -- env -C /workspace/repo "${@:2}"; }

# What the session runs: 2,000 small files and a commit of them, 300
# processes, and 500 MB through one. It writes how many milliseconds each took.
cat >"$OUT_DIR/work.sh" <<'EOF'
set -e
ms() { date +%s%3N; }
at=$(ms)
mkdir many
for i in $(seq 1 2000); do echo "$i" >"many/$i"; done
git add many
git commit -qm "Many files"
files=$(ms)
for i in $(seq 1 300); do /bin/true; done
processes=$(ms)
head -c 500000000 /dev/zero | sha256sum >/dev/null
echo "$((files - at)) $((processes - files)) $(($(ms) - processes))" >took.txt
EOF

# run_session <runtime> <n>
run_session() {
  local runtime="$1" id="$1-$2" body sid pod uid began first second took peak saved="" next kernel probed
  body="$(jq -nc --arg a "$KIND_AGENT_ID" --arg id "$id" --rawfile work "$OUT_DIR/work.sh" '
    {agent_id: $a, repository_id: "sample-app", message: ("GATE-SPEC " + ({id: $id, final: ($id + " has worked"), steps: [
      {tool: "Bash", input: {description: "do the work", command: $work, timeout: 600000}}]} | tojson))}')"
  began="$(now_ms)"
  sid="$(post /v1/sessions "$body" | jq -r .session_id)"
  wait_turn "$sid" 1
  first=$(($(now_ms) - began))

  for _ in $(seq 1 240); do
    saved="$(sql "SELECT 1 FROM sessions WHERE id = '${sid}' AND checkpoint_committed_at IS NOT NULL AND checkpoint_pending_attempt_id IS NULL")"
    [ -z "$saved" ] || break
    sleep 0.5
  done
  [ -n "$saved" ] || fail "session ${sid} was not saved"
  pod="$(pod_of "$sid")"
  kernel="$(in_pod "$pod" cat /proc/sys/kernel/osrelease)"
  [ "$(kw get pod "$pod" -o 'jsonpath={.spec.runtimeClassName}')" = "${runtime_class}" ] ||
    fail "the ${runtime} session's Pod is not under '${runtime_class}'"
  # A turn whose command was refused or failed completes too; its stream says why.
  took="$(in_pod "$pod" cat took.txt)" || {
    get "/v1/sessions/${sid}/events" --max-time 5 | grep -A 2 '^event: tool_result' >&2 || true
    fail "the command of ${sid} did not finish"
  }
  # The Pod's whole group, so gVisor's own processes count as well.
  uid="$(kw get pod "$pod" -o 'jsonpath={.metadata.uid}')"
  peak="$(docker exec "$node" sh -c "cat \$(find /sys/fs/cgroup -type d -name '*pod$(tr - _ <<<"$uid").slice')/memory.peak")"

  # Nothing of the first Pod is left for the second but what was saved.
  kw delete pod "$pod" --wait --timeout=180s >/dev/null
  kw delete pvc -l "werft.session-id=${sid}" --wait --timeout=180s >/dev/null
  # How long the scheduler takes to see a deleted Pod is no part of the second turn.
  for _ in $(seq 1 240); do
    saved="$(sql "SELECT 1 FROM sessions WHERE id = '${sid}' AND execution_id IS NULL")"
    [ -z "$saved" ] || break
    sleep 0.5
  done
  [ -n "$saved" ] || fail "session ${sid} still holds the deleted Pod"
  body="$(jq -nc --arg id "${id}-again" --arg said "${id} has worked" '{message: ("GATE-SPEC " + ({id: $id,
    probe: ($said | @base64), final: "went on", steps: []} | tojson))}')"
  began="$(now_ms)"
  post "/v1/sessions/${sid}/messages" "$body" >/dev/null
  wait_turn "$sid" 2
  second=$(($(now_ms) - began))
  next="$(pod_of "$sid")"
  [ -n "$next" ] && [ "$next" != "$pod" ] || fail "turn 2 of ${sid} did not run in a new Pod"
  [ "$(in_pod "$next" git log -1 --format=%s)" = "Many files" ] || fail "the commit of ${sid} did not come back"
  [ "$(in_pod "$next" cat took.txt)" = "$took" ] || fail "the uncommitted file of ${sid} did not come back"
  probed="$(k exec deploy/fake-messages -- bun -e 'console.log(await (await fetch("http://127.0.0.1:4011/requests")).text())' |
    jq --arg id "${id}-again" '[.[] | select(.spec_id == $id) | .probed] | length > 0 and all')"
  [ "$probed" = true ] || fail "turn 2 of ${sid} did not hold the conversation of turn 1"

  # shellcheck disable=SC2086 # three numbers
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$runtime" "$first" $took "$second" "$peak" | tee -a "$measures"
  echo "${id}: kernel ${kernel}, the node's $(uname -r)"
  if [ "$runtime" = gvisor ]; then
    [ "$kernel" != "$(uname -r)" ] || fail "the gVisor session saw the node's kernel"
  fi
  post "/v1/sessions/${sid}/terminate" \
    "$(jq -nc --argjson r "$(get "/v1/sessions/${sid}" | jq .revision)" '{expected_revision: $r, reason: "gvisor check"}')" >/dev/null
  kw wait pod -l "werft.session-id=${sid}" --for=delete --timeout=180s >/dev/null
}

forward_api
kind_release_key "$API" "$auth" || fail "the check's agent was not released"

step "sessions on the node's own runtime"
runtime_class=""
for n in $(seq 1 "$SESSIONS"); do run_session default "$n"; done
pass

step "gVisor on the node"
bundle="$OUT_DIR/gvisor.tar.zstd"
curl -fsSLo "$bundle" "$GVISOR_URL"
echo "${GVISOR_SHA512}  ${bundle}" | sha512sum -c -
mkdir "$OUT_DIR/gvisor"
tar --zstd -xf "$bundle" -C "$OUT_DIR/gvisor"
tar -C "$OUT_DIR/gvisor" -cf - . | docker exec -i "$node" tar -C /usr/local/bin -xf -
rm -rf "$bundle" "$OUT_DIR/gvisor"
docker exec "$node" runsc --version
docker exec -i "$node" cp /dev/stdin /etc/containerd/runsc.toml <<'EOF'
[runsc_config]
  systemd-cgroup = "true"
EOF
docker exec -i "$node" tee -a /etc/containerd/config.toml >/dev/null <<'EOF'

[plugins."io.containerd.grpc.v1.cri".containerd.runtimes.runsc]
  runtime_type = "io.containerd.runsc.v1"
[plugins."io.containerd.grpc.v1.cri".containerd.runtimes.runsc.options]
  TypeUrl = "io.containerd.runsc.v1.options"
  ConfigPath = "/etc/containerd/runsc.toml"
EOF
docker exec "$node" systemctl restart containerd
kubectl wait node --all --for=condition=Ready --timeout=120s
kubectl apply -f - <<'EOF'
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: gvisor
handler: runsc
EOF
upgrade() {
  helm upgrade "$RELEASE" "$root/deploy/helm/werft" --namespace "$NAMESPACE" --reuse-values --timeout 10m "$@"
  for app in api egress-proxy scheduler conversation-runtime; do
    k rollout status "deploy/${fullname}-${app}" --timeout=300s
  done
  forward_api
}
upgrade --set worker.runtimeClassName=gvisor
isolation_verdict isolated
isolation_runtime gvisor
pass

step "sessions on gVisor"
runtime_class=gvisor
for n in $(seq 1 "$SESSIONS"); do run_session gvisor "$n"; done
pass

# One node, so a Pod evicted from it while it takes no new ones has nowhere to
# go: the drain must stop after one of the two until the node takes Pods again.
step "a node drain leaves one Pod of each budget up"
upgrade --set api.podDisruptionBudget.enabled=true --set egressProxy.podDisruptionBudget.enabled=true
for app in api egress-proxy; do
  deploy="deploy/${fullname}-${app}"
  ready() { k get "$deploy" -o 'jsonpath={.status.readyReplicas}'; }
  [ "$(ready)" = 2 ] || fail "${app} has $(ready) Ready Pods, not 2"
  kubectl drain "$node" --force --ignore-daemonsets --delete-emptydir-data \
    --pod-selector="app.kubernetes.io/component=${app}" --timeout=300s >"$OUT_DIR/drain-${app}.txt" 2>&1 &
  drain=$!
  least=2
  for second in $(seq 1 300); do
    up="$(ready)"
    [ "${up:-0}" -ge "$least" ] || least="${up:-0}"
    [ "$second" != 45 ] || {
      kill -0 "$drain" 2>/dev/null || fail "the drain of ${app} did not wait for its budget"
      kubectl uncordon "$node"
    }
    kill -0 "$drain" 2>/dev/null || break
    sleep 1
  done
  wait "$drain" || { cat "$OUT_DIR/drain-${app}.txt" >&2; fail "the drain of ${app} did not end"; }
  cat "$OUT_DIR/drain-${app}.txt"
  grep -q "violate the pod's disruption budget" "$OUT_DIR/drain-${app}.txt" ||
    fail "no eviction of ${app} was refused"
  [ "$least" = 1 ] || fail "${app} went down to ${least} Ready Pods"
  k rollout status "$deploy" --timeout=300s
  echo "${app}: never below ${least} Ready of 2, and both Pods moved"
done
pass

{
  echo "## A session on gVisor and on the node's own runtime"
  echo
  echo "kind $(kind version -q), gVisor ${GVISOR_RELEASE}, $(nproc) CPUs ($(lscpu | sed -n 's/^Model name: *//p')), $(free -g | awk '/^Mem:/ { print $2 }') GiB. Medians of ${SESSIONS} sessions each, one at a time."
  echo
  echo "| What | Default runtime | gVisor | Ratio |"
  echo "| --- | --- | --- | --- |"
  column=2
  for what in "First turn, Pod start and clone included (ms)" "2,000 files and a commit (ms)" "300 processes (ms)" \
    "sha256 of 500 MB (ms)" "Second turn, in a new Pod from the save (ms)" "Peak memory of the Pod (MiB)"; do
    for runtime in default gvisor; do
      awk -F'\t' -v r="$runtime" -v c="$column" '$1 == r { print (c == 7 ? int($c / 1048576) : $c) }' "$measures" |
        sort -n | awk '{ v[NR] = $1 } END { print v[int((NR + 1) / 2)] }'
    done | paste - - | awk -F'\t' -v w="$what" '{ printf "| %s | %s | %s | %s |\n", w, $1, $2, ($1 > 0 ? sprintf("%.1f", $2 / $1) : "-") }'
    column=$((column + 1))
  done
} | tee "$OUT_DIR/table.md" >>"$SUMMARY"
cat "$OUT_DIR/table.md"
echo
echo "gvisor-check: every step passed"
