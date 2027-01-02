#!/usr/bin/env bash
# The kind smoke (CI job `k8s-smoke`): installs the chart with
# up.sh and checks, through the public API and kubectl, that the kubernetes
# execution backend and the worker NetworkPolicy hold on a real cluster.
#
#   deploy/kind/smoke.sh        run all of it; delete the cluster and registry
#                               at the end if this run created them
#   deploy/kind/smoke.sh down   delete them (up.sh down)
#
# Each step prints `== k8s-smoke: <step>` and ends in `PASS <step>`; any
# failure exits non-zero after printing the cluster's state.
#
# Settings, besides up.sh's (CLUSTER_NAME, REGISTRY_PORT, CLUSTER_PROVIDER,
# EXTRA_VALUES, the CI mirror):
#   KIND_MODEL=fake      default: the fake-model settings and fake
#                        Messages API; no provider account, no cost
#   KIND_MODEL=real      opt-in, paid: an agent on the real-model connection
#                        against api.anthropic.com, under a 1 USD session
#                        cost limit. The key is the shell's ANTHROPIC_API_KEY,
#                        else the ANTHROPIC_API_KEY line of the file
#                        AGENT_PLATFORM_DOTENV names (default .env), read by
#                        scripts/lib/real-model-key.sh. up.sh stores it on the
#                        anthropic connection through the console API, on
#                        stdin: it is never printed nor put in an argument.
#   KEEP_CLUSTER=1       leave the cluster up for a look afterwards
#   RELEASE_POD_SECURITY up.sh's, default restricted: the release namespace
#                        enforces it, and a new install's worker namespace
#                        takes the label over, its worker Pods admitted
#                        under it; empty for none
#   SMOKE_USER_NAMESPACE=1  also start a user-namespace probe Pod; the node's
#                        runtime must be able to (CI: crun)
#   SMOKE_PART           all (default), or the half of the steps one of CI's two
#                        jobs runs: core, or levels (the runtime class and docker
#                        upgrades). Both install first.
#   PROBE_IMAGE          busybox for the egress probe, by digest
#   K8S_BACKEND_TEST_IMAGE  the contract suite's image (its README)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
export CLUSTER_NAME="${CLUSTER_NAME:-werft-smoke}"
export KIND_MODEL="${KIND_MODEL:-fake}"
export NAMESPACE="${NAMESPACE:-werft}"
export RELEASE="${RELEASE:-werft}"
export RELEASE_POD_SECURITY="${RELEASE_POD_SECURITY-restricted}"
# The hook after every install and upgrade sleeps the longest grace period, and
# no step here reads an answer from a Pod on its way out (upgrade.sh does, and
# keeps the chart's).
export KIND_SHORT_GRACE=1
part="${SMOKE_PART:-all}"
case "$part" in
  all | core | levels) ;;
  *) echo "SMOKE_PART must be all, core or levels, not '${part}'" >&2; exit 1 ;;
esac
# As up.sh checks it.
if ! [[ "$NAMESPACE" =~ ^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$ ]]; then
  echo "NAMESPACE must be a Kubernetes namespace name, not '${NAMESPACE}'" >&2
  exit 1
fi
# up.sh's default.
export STATE_DIR="${STATE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/werft/kind/${CLUSTER_NAME}}"
export KUBECONFIG="${STATE_DIR}/kubeconfig"
PROBE_IMAGE="${PROBE_IMAGE:-busybox@sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662}"
API_PORT="${SMOKE_API_PORT:-13080}"
API="http://127.0.0.1:${API_PORT}"

if [ "${1:-}" = down ]; then
  exec "$here/up.sh" down
fi
case "$KIND_MODEL" in
  fake | real) ;;
  *) echo "KIND_MODEL must be fake or real, not '${KIND_MODEL}'" >&2; exit 1 ;;
esac

# shellcheck source=lib.sh
. "$here/lib.sh"
kind_suite k8s-smoke
fullname="$(kind_fullname)"

# A kind or docker error must not read as "no cluster": the teardown below
# would then delete a cluster this run did not create.
created=""
clusters="$(kind get clusters)"
grep -qx "$CLUSTER_NAME" <<<"$clusters" || created=1
forward=""
auth="$STATE_DIR/smoke-auth-header"
# A cluster this run creates stays when its creation fails, for the node logs
# below; the teardown deletes it.
[ -z "$created" ] || export KIND_RETAIN=1
# What each kind node says of itself, API server or not. kubelet and containerd
# log names and errors, not Secret values.
node_logs() {
  local node unit
  for node in $(kind get nodes --name "$CLUSTER_NAME" 2>/dev/null); do
    echo "-- node ${node}: containers" >&2
    docker exec "$node" crictl ps -a >&2 || true
    for unit in kubelet containerd; do
      echo "-- node ${node}: ${unit}" >&2
      docker exec "$node" journalctl -u "$unit" --no-pager -n 2000 >&2 || true
    done
  done
}
finish() {
  local status=$?
  [ -z "$forward" ] || kill "$forward" 2>/dev/null || true
  rm -f "$auth" "$auth.approve" "$STATE_DIR"/smoke-enroll-token*
  [ "$status" = 0 ] || node_logs
  if [ "$status" != 0 ] && [ -f "$KUBECONFIG" ]; then
    echo "== k8s-smoke: state after the failure (step ${current:-none}, exit ${status})" >&2
    k get deploy,pods,pvc,networkpolicy -o wide >&2 || true
    kubectl -n "${worker_namespace:-$NAMESPACE}" get pods,pvc,networkpolicy -o wide --show-labels >&2 || true
    for app in scheduler api egress-proxy; do
      echo "-- logs ${app}" >&2
      k logs "deploy/${fullname}-${app}" --tail=150 --all-containers >&2 || true
    done
  fi
  if [ -n "$created" ] && [ "${KEEP_CLUSTER:-}" != 1 ]; then
    "$here/up.sh" down || true
  fi
  exit "$status"
}
trap finish EXIT

# The verdict line of the upgrade-check Job the last upgrade ran.
upgrade_check_verdict() {
  local verdict
  verdict="$(k logs "job/${fullname}-upgrade-check" | jq -c 'select(.verdict)')"
  echo "upgrade-check: ${verdict}"
  echo "$verdict" | jq -e "$1" >/dev/null || fail "upgrade-check did not say $1"
}
helm_status() {
  helm status "$RELEASE" --namespace "$NAMESPACE" -o json | jq -r .info.status
}

# up.sh takes one EXTRA_VALUES file, and KIND_MODEL=real refuses a second run.
retried=""
if [ "$part" != levels ] && [ -n "$created" ] && [ "$KIND_MODEL" = fake ] && [ -z "${EXTRA_VALUES:-}" ]; then
  # On a fresh cluster with the fake model and no EXTRA_VALUES: up.sh with a
  # migrate Job that cannot be scheduled leaves a failed release and no
  # Deployment.
  step failed-install
  mkdir -p "$STATE_DIR"
  chmod 700 "$STATE_DIR"
  cat >"$STATE_DIR/smoke-failed-install.yaml" <<'EOF'
migrate:
  activeDeadlineSeconds: 30
  resources:
    requests: {cpu: "1000"}
EOF
  if EXTRA_VALUES="$STATE_DIR/smoke-failed-install.yaml" "$here/up.sh"; then
    fail "the install succeeded with a migrate Job no node can hold"
  fi
  # up.sh fails for other reasons too; only this failure is the one wanted.
  [ "$(helm_status)" = failed ] || fail "the release is $(helm_status), not failed"
  k get job "${fullname}-migrate" -o json |
    jq -e '.status.conditions[]? | select(.type == "Failed" and .reason == "DeadlineExceeded")' ||
    fail "the migrate Job did not hit its deadline"
  k get events --field-selector reason=FailedScheduling -o jsonpath='{.items[*].involvedObject.name}' |
    grep "${fullname}-migrate-" >/dev/null ||
    fail "the migrate Pod was never refused a node"
  [ -z "$(k get deploy "${fullname}-scheduler" -o name --ignore-not-found)" ] ||
    fail "the failed install left a scheduler Deployment"
  retried=1
  pass
fi

# up.sh: chart up, /readyz and /docs 200. After failed-install this is the
# retry, which upgrade-check must let through.
step install
"$here/up.sh"
# up.sh needed it for KIND_MODEL=real; nothing after this does.
unset ANTHROPIC_API_KEY
if [ -n "$retried" ]; then
  [ "$(helm_status)" = deployed ] || fail "the retry left the release $(helm_status)"
  upgrade_check_verdict '.verdict == "proceed" and .deployedWorker == null'
fi
# Ready is the conversation runtime's loop having asked the api for a turn:
# through the egress proxy, by the Service's address, with no resolver.
if [ "$KIND_MODEL" = fake ]; then
  k rollout status "deploy/${fullname}-conversation-runtime" --timeout=300s
fi
# The install's hook judges too, with the addresses the isolation-check-targets
# hook handed over, though no Service of the release existed when it rendered.
isolation_verdict isolated
# What kind's network lets through is not held, only that the Pod was given
# its node's address and tried both ports.
for port in 10250 22; do
  grep -E "^(WARNING  |ok       )node port ${port} |^UNKNOWN  node port ${port} was not determined: the connection failed" <<<"$isolation_log" ||
    fail "the isolation check did not try the node's port ${port}"
  # up.sh's kind uses IPv4 only.
  grep "^UNKNOWN  node port ${port} over IPv6 was not determined: " <<<"$isolation_log" ||
    fail "the isolation check did not say the node's port ${port} is unknown over IPv6"
done
handoff_matches
pass

if [ "$part" != levels ]; then # core, to `fi # core`

# A `hostUsers: false` Pod starts and its root is not the node's root. CI asks
# for it on a node image that can (ci.yml); a node that cannot fails here.
if [ "${SMOKE_USER_NAMESPACE:-}" = 1 ]; then
  step user-namespace
  probe_pod k8s-smoke-userns "app: k8s-smoke-probe" 600 "$NAMESPACE" false
  uid_map="$(k exec k8s-smoke-userns -- cat /proc/self/uid_map)"
  echo "uid_map: ${uid_map}"
  awk '$1 == 0 && $2 != 0 { mapped = 1 } END { exit !mapped }' <<<"$uid_map" ||
    fail "uid 0 in the Pod is uid 0 on the node"
  k delete pod k8s-smoke-userns --wait=false >/dev/null
  pass
fi

# The apps hold APP_DATABASE_URL: every connection a Werft role keeps open is
# werft_app's, not the table owner's, and werft_app may not delete an audit row.
step app-role
app_users="$(k exec deploy/postgres -- psql -U postgres -d sessions -Atc \
  "SELECT string_agg(DISTINCT usename::text, ',') FROM pg_stat_activity WHERE application_name LIKE 'werft:%'")"
[ "$app_users" = werft_app ] || fail "the apps connect as '${app_users}', not werft_app alone"
if denied="$(k exec deploy/postgres -- psql -U postgres -d sessions -v ON_ERROR_STOP=1 -Atc \
  "SET ROLE werft_app; DELETE FROM authz_decisions" 2>&1)"; then
  fail "werft_app deleted audit rows"
fi
grep -q "permission denied" <<<"$denied" || fail "the audit delete failed otherwise: ${denied}"
pass

# One session reaches turn 1 completed in a worker Pod the scheduler launched,
# with sample-app cloned from the git host and its usage recorded.
step session
{ set +x; } 2>/dev/null
umask 077
# shellcheck source=release-key.sh
. "$here/release-key.sh"
k port-forward --address 127.0.0.1 "svc/${fullname}-api" "${API_PORT}:3000" >"$STATE_DIR/smoke-port-forward.log" 2>&1 &
forward=$!
# Only through our own forward: one that failed (the port taken) would hand
# the key below to whatever listens there.
for _ in $(seq 1 30); do
  kill -0 "$forward" 2>/dev/null || fail "kubectl port-forward on ${API_PORT} exited; set SMOKE_API_PORT"
  grep -q "Forwarding from" "$STATE_DIR/smoke-port-forward.log" &&
    curl -s -o /dev/null "$API/healthz" && break
  sleep 1
done
# Every session runs an agent release: the first owner releases the smoke's
# agent and its key, in a 0600 header file, starts the session.
kind_release_key "$API" "$auth" || fail "the smoke's agent was not released"
get() { curl -sS --fail-with-body "$API$1" -H @"$auth"; }
post() {
  curl -sS --fail-with-body "$API$1" -H @"$auth" -H 'Content-Type: application/json' \
    -H "Idempotency-Key: $(openssl rand -hex 16)" -d "$2"
}
installation="$(k get "deploy/${fullname}-scheduler" \
  -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="EXECUTION_INSTALLATION_ID")].value}')"
workers="app.kubernetes.io/part-of=werft,app.kubernetes.io/component=worker,werft.installation=${installation}"
worker_namespace="$(kind_worker_namespace)"
[ -n "$worker_namespace" ] || fail "the scheduler names no worker namespace"
kw() { kubectl -n "$worker_namespace" "$@"; }

if [ "$KIND_MODEL" = fake ]; then
  body="$(jq -nc --arg r "$KIND_AGENT_ID" '{agent_id: $r, repository_id: "sample-app",
    message: ("GATE-SPEC " + ({id: "kind-smoke", steps: [], final: "kind smoke done"} | tojson))}')"
else
  body="$(jq -nc --arg r "$KIND_AGENT_ID" '{agent_id: $r, repository_id: "sample-app",
    message: "Reply with the single word ok. Use no tools."}')"
fi
created_session="$(post /v1/sessions "$body")"
echo "$created_session" | jq -c .
sid="$(echo "$created_session" | jq -r .session_id)"
# The worker Pod is looked at while the turn runs: after it, the Pod may
# already be on its way out.
pod=""
turn=""
for _ in $(seq 1 600); do
  if [ -z "$pod" ]; then
    # Cut here, not with head: under pipefail its early exit fails kubectl.
    pod="$(kw get pods -l "${workers},werft.session-id=${sid}" -o name 2>/dev/null)"
    pod="${pod%%$'\n'*}"
  fi
  if [ -n "$pod" ] && [ -z "${pod_listing:-}" ]; then
    # Gone again before it was read: look for the next one.
    pod_listing="$(kw get "$pod" -o wide --show-labels 2>/dev/null)" &&
      mounted="$(kw get "$pod" -o jsonpath='{.spec.volumes[?(@.name=="workspace")].persistentVolumeClaim.claimName}' 2>/dev/null)" ||
      { pod=""; pod_listing=""; }
  fi
  turn="$(get "/v1/sessions/${sid}/turns/1" | jq -r .status)"
  case "$turn" in completed | failed | interrupted | cancelled | outcome_unknown) break ;; esac
  sleep 1
done
echo "turn 1: ${turn}"
[ "$turn" = completed ] || fail "turn 1 ended ${turn:-nowhere}"
[ -n "${pod_listing:-}" ] || fail "no Pod labelled ${workers} ran the session"
echo "worker Pod the scheduler launched:"
echo "$pod_listing"
[ "${mounted:-}" = "werft-ws-${installation}-${sid}" ] ||
  fail "the Pod mounts claim '${mounted:-}', not werft-ws-${installation}-${sid}"
kw get pvc "$mounted" -o json |
  jq -e --arg sid "$sid" --arg inst "$installation" '.metadata.labels
    | .["app.kubernetes.io/part-of"] == "werft" and .["werft.session-id"] == $sid
      and .["werft.installation"] == $inst' >/dev/null ||
  fail "claim ${mounted} does not carry the werft labels"
# A turn can complete without its workspace, so ask the git host itself.
clones="$(k exec deploy/fake-git -- bun -e 'console.log(await (await fetch("http://127.0.0.1:3000/requests")).text())')"
echo "$clones" | jq -c '[.[] | select(.path | contains("sample-app"))]'
echo "$clones" | jq -e 'any(.[]; .path == "/agent/sample-app.git/git-upload-pack" and .status == 200)' >/dev/null ||
  fail "the git host served no clone of sample-app"
usage="$(get "/v1/sessions/${sid}/usage")"
echo "$usage" | jq -c '{token_count, cost: .cost | {amount_usd, kind, reported_turn_count}}'
echo "$usage" | jq -e '.token_count > 0 and .cost.reported_turn_count >= 1' >/dev/null ||
  fail "no usage recorded"
pass

# The scheduler read the install's isolation-check Pod, and the console's
# settings answer with what it found. The installation's settings are the
# owner's, so their session cookie reads them.
step isolation-result
found=""
for _ in $(seq 1 90); do
  settings="$(curl -sS --fail-with-body "$API/v1/installation-config" -H @"${auth}.approve")"
  found="$(jq -c '{worker_isolation_check, docker_gate}' <<<"$settings")"
  jq -e '.worker_isolation_check.state == "passed"' <<<"$found" >/dev/null && break
  sleep 1
done
echo "$found"
jq -e '.worker_isolation_check | .state == "passed" and .checked_at != null and .reached == []' \
  <<<"$found" >/dev/null || fail "the settings do not say the worker check passed"
# Docker is off in this release, so there is no gate to speak of.
jq -e '.docker_gate == null' <<<"$found" >/dev/null || fail "a release without Docker answers a Docker gate"
pass

# After terminate, the scheduler's own passes end the session's worker Pod and
# leave its workspace PVC, which is not an hour old. A pass told to take any age
# reclaims that PVC and no other.
step reclaim
session_resources() { kw get pods -l "werft.session-id=${sid}" "$@"; }
claim_of() { kw get pvc -l "werft.session-id=$1" -o name; }
# A session that stays, for a workspace the pass must leave.
staying="$(post /v1/sessions "$body" | jq -r .session_id)"
for _ in $(seq 1 180); do
  [ -z "$(claim_of "$staying")" ] || break
  sleep 1
done
[ -n "$(claim_of "$staying")" ] || fail "no workspace was made for ${staying} in 180s"
echo "before terminate:"
session_resources
claim_of "$sid"
revision="$(get "/v1/sessions/${sid}" | jq .revision)"
post "/v1/sessions/${sid}/terminate" \
  "$(jq -nc --argjson r "$revision" '{expected_revision: $r, reason: "kind smoke"}')" | jq -c .
left=""
for _ in $(seq 1 180); do
  left="$(session_resources -o name 2>/dev/null)"
  [ -z "$left" ] && break
  sleep 1
done
echo "after terminate:"
session_resources 2>&1
[ -z "$left" ] || fail "still there after 180s: $(echo "$left" | tr '\n' ' ')"
get "/v1/sessions/${sid}" | jq -c '{status, admission_state}'
in_scheduler() { k exec "deploy/${fullname}-scheduler" -- "$@"; }
# shellcheck source=../../scripts/lib/scheduler-pass.sh
. "$root/scripts/lib/scheduler-pass.sh"
wait_scheduler_pass in_scheduler || fail "the scheduler runs no pass of its own"
[ -n "$(claim_of "$sid")" ] || fail "a pass took a workspace less than an hour old"
# The role's own passes hold the lock now and then; this one then did nothing.
reclaimed=""
for _ in $(seq 1 30); do
  reclaimed="$(in_scheduler bun -e 'const { main } = await import("/app/apps/control-host/src/scheduler/main.ts");
    const { skipped, workspacesReclaimed } = await main(process.env, { workspaceGcMinAgeSec: 0 });
    console.log("reclaimed " + JSON.stringify(skipped ? null : workspacesReclaimed));' |
    sed -n 's/^reclaimed //p')"
  [ "$reclaimed" = null ] || break
  sleep 2
done
echo "a pass at any age reclaimed ${reclaimed}"
[ "$reclaimed" = "$(jq -nc --arg claim "$mounted" '[$claim]')" ] || fail "not ${mounted} alone"
for _ in $(seq 1 60); do
  [ -n "$(claim_of "$sid")" ] || break
  sleep 1
done
[ -z "$(claim_of "$sid")" ] || fail "${mounted} is still there"
[ -n "$(claim_of "$staying")" ] || fail "the workspace of ${staying} went too"
post "/v1/sessions/${staying}/terminate" \
  "$(get "/v1/sessions/${staying}" | jq -c '{expected_revision: .revision, reason: "kind smoke"}')" >/dev/null
pass

# With the audit log's copy on, the reconciler uploads rows under the key the
# install's hook made and migrate put in the database.
step audit-export
as_owner() { curl -sS --fail-with-body "$API$1" -H @"$auth.approve" "${@:2}"; }
audit_export() { as_owner /v1/installation-config | jq -c .audit_export; }
# Waits for an upload after the one noted in $1; each read of the audit log
# writes a row to upload.
audit_uploaded_after() {
  local status=""
  for _ in $(seq 1 120); do
    as_owner "/v1/audit/events?limit=1" >/dev/null
    status="$(audit_export)"
    jq -e --arg last "$1" '.state == "running" and (.last_uploaded_at // "") > $last' \
      <<<"$status" >/dev/null && { echo "$status"; return; }
    sleep 2
  done
  fail "no audit rows were uploaded after '$1': ${status}"
}
as_owner /v1/installation-config -X PATCH -H 'Content-Type: application/json' \
  -d '{"audit_export_enabled":true}' >/dev/null
audit_uploaded_after ""
pass

# A Pod with the worker labels reaches the egress proxy (3128, 3129) and
# nothing else: api 3000, authorizer 3100, postgres, localstack, cloud metadata
# and DNS are blocked; an unlabelled Pod gets the opposite answers (the proxy
# admits workers alone), so the network itself is up.
step egress
cluster_ip() { kubectl -n "$1" get svc "$2" -o jsonpath='{.spec.clusterIP}'; }
proxy="$(cluster_ip "$NAMESPACE" "${fullname}-egress-proxy")"
api="$(cluster_ip "$NAMESPACE" "${fullname}-api")"
authorizer="$(cluster_ip "$NAMESPACE" "${fullname}-api-authorizer")"
internal="$(cluster_ip "$NAMESPACE" "${fullname}-api-internal")"
postgres="$(cluster_ip "$NAMESPACE" postgres)"
localstack="$(cluster_ip "$NAMESPACE" localstack)"
dns="$(cluster_ip kube-system kube-dns)"
probe_pod k8s-smoke-worker "app.kubernetes.io/part-of: werft, app.kubernetes.io/component: worker, werft.installation: \"${installation}\"" 600 "$worker_namespace"
probe_pod k8s-smoke-control "app: k8s-smoke-probe" 600
kw get pod k8s-smoke-worker --show-labels
k get pod k8s-smoke-control --show-labels
# Where each probe runs: the worker one where the scheduler puts workers.
namespace_of() {
  if [ "$1" = k8s-smoke-worker ]; then echo "$worker_namespace"; else echo "$NAMESPACE"; fi
}
bad=0
# check <pod> <what> <expected open|blocked> <command...>
check() {
  local pod="$1" what="$2" want="$3" got=blocked
  shift 3
  kubectl -n "$(namespace_of "$pod")" exec "$pod" -- timeout 8 "$@" >/dev/null 2>&1 && got=open
  local verdict=ok
  [ "$got" = "$want" ] || { verdict=WRONG; bad=1; }
  printf '%-18s %-34s %-8s (want %-7s) %s\n' "$pod" "$what" "$got" "$want" "$verdict"
}
tcp() { echo nc -z -w 5 "$1" "$2"; }
# The proxy admits workers alone; everything else is the other way round.
for pod in k8s-smoke-worker k8s-smoke-control; do
  if [ "$pod" = k8s-smoke-worker ]; then
    proxied=open closed=blocked
  else
    proxied=blocked closed=open
  fi
  check "$pod" "egress-proxy ${proxy}:3128" "$proxied" $(tcp "$proxy" 3128)
  check "$pod" "egress-proxy ${proxy}:3129" "$proxied" $(tcp "$proxy" 3129)
  check "$pod" "api ${api}:3000" "$closed" $(tcp "$api" 3000)
  check "$pod" "postgres ${postgres}:5432" "$closed" $(tcp "$postgres" 5432)
  check "$pod" "localstack ${localstack}:4566" "$closed" $(tcp "$localstack" 4566)
  check "$pod" "dns ${dns}:53/tcp" "$closed" $(tcp "$dns" 53)
  check "$pod" "dns ${dns}:53/udp" "$closed" nslookup kubernetes.default.svc.cluster.local "$dns"
done
# Only the egress proxy may reach these, so the unlabelled Pod is blocked too.
check k8s-smoke-worker "authorizer ${authorizer}:3100" blocked $(tcp "$authorizer" 3100)
check k8s-smoke-control "authorizer ${authorizer}:3100" blocked $(tcp "$authorizer" 3100)
check k8s-smoke-worker "internal ${internal}:3200" blocked $(tcp "$internal" 3200)
check k8s-smoke-control "internal ${internal}:3200" blocked $(tcp "$internal" 3200)
# Nothing answers there on kind; on a cloud node the policy is what stops it.
check k8s-smoke-worker "metadata 169.254.169.254:80" blocked $(tcp 169.254.169.254 80)
kw delete pod k8s-smoke-worker --wait=false >/dev/null
k delete pod k8s-smoke-control --wait=false >/dev/null
[ "$bad" = 0 ] || fail "a connection above is not what the NetworkPolicy should allow"
pass

# A new install puts workers in a namespace of their own, and the scheduler
# touches no Secret there or in the release's, and starts nothing but Pods.
step worker-namespace
echo "workers run in ${worker_namespace}"
if [ -n "$created" ] && [ "$worker_namespace" = "$NAMESPACE" ]; then
  fail "a new install launches workers in the release namespace ${NAMESPACE}"
fi
scheduler_sa="system:serviceaccount:${NAMESPACE}:${fullname}-scheduler"
# can <verb> <resource>[/<subresource>] <namespace>: yes or no, as the API
# server answers for the scheduler. can-i itself reads `pods/exec` as a Pod
# named exec.
can() {
  local subresource=""
  case "$2" in */*) subresource="--subresource=${2#*/}" ;; esac
  kubectl auth can-i "$1" "${2%/*}" ${subresource:+"$subresource"} -n "$3" --as="$scheduler_sa" 2>/dev/null || true
}
[ "$(can get pods/log "$worker_namespace")" = yes ] || fail "the scheduler cannot read Pod logs in ${worker_namespace}"
[ "$(can create pods "$worker_namespace")" = yes ] || fail "the scheduler cannot create Pods in ${worker_namespace}"
for namespace in "$worker_namespace" "$NAMESPACE"; do
  for verb in get list watch create update patch delete; do
    [ "$(can "$verb" secrets "$namespace")" = no ] || fail "the scheduler can ${verb} Secrets in ${namespace}"
  done
  for resource in deployments.apps daemonsets.apps statefulsets.apps replicasets.apps replicationcontrollers jobs.batch cronjobs.batch \
    pods/exec pods/attach pods/ephemeralcontainers serviceaccounts/token configmaps roles.rbac.authorization.k8s.io; do
    [ "$(can create "$resource" "$namespace")" = no ] || fail "the scheduler can create ${resource} in ${namespace}"
  done
done
# A session ran above, and nothing was made for it to register with.
[ -z "$(kw get secrets -l werft.session-execution-id -o name)" ] || fail "a worker was given a Secret"
kubectl get namespace "$worker_namespace" \
  -o jsonpath='{.metadata.annotations.helm\.sh/resource-policy}{"\n"}'
# The level the release namespace enforces, copied: the session above ran
# its worker Pod under it.
enforce() {
  kubectl get namespace "$1" -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}'
}
echo "pod-security enforce: ${NAMESPACE} '$(enforce "$NAMESPACE")', ${worker_namespace} '$(enforce "$worker_namespace")'"
if [ "$worker_namespace" != "$NAMESPACE" ] && [ "$(enforce "$worker_namespace")" != "$(enforce "$NAMESPACE")" ]; then
  fail "${worker_namespace} does not enforce the Pod Security level of ${NAMESPACE}"
fi
pass

# The rules on the Pods the scheduler makes (worker-pods-policy.yaml), on the
# Pod of a session that waits for an approval, and what the token that Pod
# registered with is good for besides: nothing.
step worker-pod-rules
rules_sid="$(post /v1/sessions "$(jq -nc --arg r "$KIND_AGENT_ID" '{agent_id: $r, repository_id: "sample-app",
  message: ("GATE-SPEC " + ({id: "worker-rules", final: "done", steps: [{tool: "Write", input: {file_path: ".kube/rules.txt", content: "x"}}]} | tojson))}')" |
  jq -r .session_id)"
for _ in $(seq 1 180); do
  [ "$(get "/v1/sessions/${rules_sid}" | jq -r .status)" != needs_input ] || break
  sleep 1
done
rules_pod="$(kw get pods -l "${workers},werft.session-id=${rules_sid}" -o name)"
[ "$(grep -c . <<<"$rules_pod")" = 1 ] || fail "the waiting session has not one worker Pod: '${rules_pod}'"
worker_rules "$(kw get "$rules_pod" -o json)"
# patched <refused|admitted> <what> <JSON patch>, on the running Pod.
patched() {
  local got=admitted said
  said="$(kw patch "$rules_pod" --as="$scheduler_sa" --dry-run=server --type=json -p "$3" 2>&1)" || got=refused
  [ "$got" = "$1" ] || fail "a running worker Pod given $2 is ${got}: ${said}"
  echo "${got} on a running worker Pod: $2"
}
patched admitted "another annotation" '[{"op": "add", "path": "/metadata/annotations/werft.smoke", "value": "x"}]'
patched refused "another image" '[{"op": "replace", "path": "/spec/containers/0/image", "value": "busybox"}]'
patched refused "a container" '[{"op": "add", "path": "/spec/containers/-", "value": {"name": "x", "image": "busybox"}}]'
patched refused "a volume" '[{"op": "add", "path": "/spec/volumes/-", "value": {"name": "x", "secret": {"secretName": "x"}}}]'
patched refused "a deadline" '[{"op": "add", "path": "/spec/activeDeadlineSeconds", "value": 1}]'
patched refused "no component label" '[{"op": "remove", "path": "/metadata/labels/app.kubernetes.io~1component"}]'
patched refused "no installation label" '[{"op": "remove", "path": "/metadata/labels/werft.installation"}]'
# Its text goes to files of this run alone, and is never printed.
enroll="$STATE_DIR/smoke-enroll-token"
kw exec "$rules_pod" -c worker -- cat /var/run/secrets/werft/worker/token >"$enroll"
[ "$(wc -c <"$enroll")" -gt 200 ] || fail "the worker Pod holds no token to register with"
{ printf 'Authorization: Bearer '; cat "$enroll"; } >"$enroll.header"
kubectl config view --raw --minify -o jsonpath='{.clusters[0].cluster.certificate-authority-data}' | base64 -d >"$STATE_DIR/smoke-ca.crt"
answered="$(curl -sS -o /dev/null -w '%{http_code}' --cacert "$STATE_DIR/smoke-ca.crt" -H @"$enroll.header" \
  "$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')/api/v1/namespaces/${worker_namespace}/pods")"
[ "$answered" = 401 ] || fail "the Kubernetes API answered the worker's token ${answered}, not 401"
echo "the Kubernetes API refuses the token: ${answered}"
# nowhere <what>: the text on stdin does not hold it.
nowhere() {
  local found
  found="$(grep -cF -f "$enroll" || true)"
  [ "$found" = 0 ] || fail "the worker's token is in $1"
  echo "the worker's token is not in $1"
}
for app in api scheduler egress-proxy reconciler; do
  k logs "deploy/${fullname}-${app}" --all-containers | nowhere "the ${app}'s log"
done
kw logs "$rules_pod" --all-containers | nowhere "the worker's log"
kubectl get events -A -o json | nowhere "the cluster's events"
k exec deploy/postgres -- pg_dump -U postgres -d sessions --data-only | nowhere "the database"
rm -f "$enroll" "$enroll.header"
post "/v1/sessions/${rules_sid}/terminate" \
  "$(get "/v1/sessions/${rules_sid}" | jq -c '{expected_revision: .revision, reason: "kind smoke"}')" >/dev/null
pass

# The namespace the chart made for workers carries the labels it renders:
# the release's selector labels, so `helm uninstall` and an operator's
# selector find it.
step namespace-labels
began=$SECONDS
if [ "$worker_namespace" = "$NAMESPACE" ]; then
  echo "workers run in the release namespace; the chart made no namespace"
else
  labels="$(kubectl get namespace "$worker_namespace" -o json | jq -c .metadata.labels)"
  echo "${worker_namespace} labels: ${labels}"
  jq -e --arg release "$RELEASE" '
    .["app.kubernetes.io/name"] == "werft" and
    .["app.kubernetes.io/instance"] == $release and
    .["app.kubernetes.io/component"] == "worker" and
    .["app.kubernetes.io/part-of"] == "werft" and
    .["app.kubernetes.io/managed-by"] == "Helm"' <<<"$labels" >/dev/null ||
    fail "${worker_namespace} lacks the chart's labels"
fi
echo "namespace-labels took $((SECONDS - began))s"
pass

# The isolation check trusts what it reaches only once a control address,
# where nothing answers, takes no connection. Run again as a Job of its own:
# with the control closed (as installed) the verdict is the install's;
# with a control that answers (the egress proxy, the one address a worker
# reaches) it is unproven, whatever the policy holds.
step isolation-control
began=$SECONDS
isolation_rerun closed
[ "$(jq -r .verdict <<<"$rerun_verdict")" = isolated ] ||
  fail "with the control closed the check said ${rerun_verdict}, not isolated"
proxy_target="$(sed -n 's/^ok  *egress proxy \([^ ]*\) answers.*/\1/p' <<<"$rerun_log")"
[ -n "$proxy_target" ] || fail "the check named no egress proxy that answers"
isolation_rerun open "$proxy_target"
grep -q "^UNPROVEN ${proxy_target}, where nothing answers, took a connection" <<<"$rerun_log" ||
  fail "the open control left no UNPROVEN line"
[ "$(jq -r .verdict <<<"$rerun_verdict")" = unproven ] ||
  fail "with the control open the check said ${rerun_verdict}, not unproven"
echo "isolation-control took $((SECONDS - began))s"
pass

# A helm upgrade with the same values, no worker runtime set, passes
# upgrade-check and the api stays ready. The audit export's key is a new one
# after it, and the reconciler already running reads it.
step upgrade
export_key_uid() { k get secret "${fullname}-audit-export-key" -o jsonpath='{.metadata.uid}'; }
export_key="$(export_key_uid)"
helm get values "$RELEASE" --namespace "$NAMESPACE" -o json >"$STATE_DIR/smoke-release-values.json"
helm upgrade "$RELEASE" "$root/deploy/helm/werft" \
  --namespace "$NAMESPACE" -f "$STATE_DIR/smoke-release-values.json" --timeout 10m
[ "$(helm_status)" = deployed ] || fail "the upgrade left the release $(helm_status)"
upgrade_check_verdict '.verdict == "proceed" and .deployedWorker == .targetWorker'
isolation_verdict isolated
k rollout status "deploy/${fullname}-api" --timeout=300s
# The values did not change, so no Pod did and the forward still holds.
curl -sS --fail-with-body "$API/readyz" | jq -c .
[ "$(export_key_uid)" != "$export_key" ] || fail "the upgrade kept the audit export's key"
audit_uploaded_after "$(audit_export | jq -r '.last_uploaded_at // ""')"
pass

# A worker image without the code that registers by its Pod, busybox here, stops
# the upgrade before anything of the release changes, and the check says why.
step outdated-worker-image
scheduler_before="$(k get deploy "${fullname}-scheduler" -o jsonpath='{.metadata.generation}')"
if helm upgrade "$RELEASE" "$root/deploy/helm/werft" --namespace "$NAMESPACE" \
  -f "$STATE_DIR/smoke-release-values.json" --timeout 10m \
  --set images.worker.repository="${PROBE_IMAGE%@*}" --set images.worker.digest="${PROBE_IMAGE#*@}" \
  --set-json 'images.worker.runtime={"cliVersion":"2.1.280","engine":"claude","profileDigestScheme":1,"sdkVersion":"0.3.280"}'; then
  fail "the upgrade passed with a worker image that cannot register"
fi
upgrade_check_verdict '.verdict == "refused" and (.reason | contains("Upgrade to v0.11.0 first"))'
[ "$(k get deploy "${fullname}-scheduler" -o jsonpath='{.metadata.generation}')" = "$scheduler_before" ] ||
  fail "the stopped upgrade changed the scheduler"
pass

# The KubernetesBackend contract and integration suites (K8S_BACKEND_TEST=1)
# against this cluster.
step contract
cd "$root"
log="$STATE_DIR/smoke-contract.log"
K8S_BACKEND_TEST=1 bun test \
  packages/adapters/execution/kubernetes/src/backend.contract.integration.test.ts \
  packages/adapters/execution/kubernetes/src/backend.integration.test.ts 2>&1 | tee "$log"
# A suite that skipped instead of running is not a pass.
grep -Eq '^ *[1-9][0-9]* pass$' "$log" || fail "no test ran"
! grep -Eq '^ *[1-9][0-9]* (skip|todo|fail)$' "$log" || fail "a test skipped or failed"
pass

fi # core

if [ "$part" != core ]; then # levels, to `fi # levels`

# A class whose handler no node has: the upgrade fails before the check's own
# 240 seconds are over, and helm's output names what to fix. The next step
# upgrades from the release deployed before this one.
step missing-handler
kubectl apply -f - <<EOF
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: werft-no-handler
handler: werft-no-handler
EOF
log="$STATE_DIR/smoke-missing-handler.log"
if helm upgrade "$RELEASE" "$root/deploy/helm/werft" \
  --namespace "$NAMESPACE" --reuse-values --set worker.vm.runtimeClassName=werft-no-handler --timeout 10m >"$log" 2>&1; then
  fail "the upgrade passed with a class no node has a handler for"
fi
cat "$log"
# helm wraps a hook's line in one of its own.
grep -q "FAIL     the handler of RuntimeClass werft-no-handler is not on node " "$log" ||
  fail "helm's output does not say the handler is missing"
took="$(k get job "${fullname}-isolation-vm" -o json |
  jq '(.status.conditions[] | select(.type == "Failed") | .lastTransitionTime | fromdate) - (.status.startTime | fromdate)')"
echo "the hook ended after ${took}s"
[ "$took" -lt 240 ] || fail "the hook took ${took}s, not less than the check's 240"
pass

# The highest level's own isolation-check Job (`-vm`), among the last steps
# because the release keeps the setting: a RuntimeClass over runc stands in for the
# microVM class, since kind has no /dev/kvm. The verdict proves the worker
# NetworkPolicy holds for a Pod under that class's own name; it does not prove
# microVM isolation, which no step here can.
step highest-level
vm_class=werft-vm-standin
kubectl apply -f - <<EOF
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: ${vm_class}
handler: runc
EOF
helm upgrade "$RELEASE" "$root/deploy/helm/werft" \
  --namespace "$NAMESPACE" --reuse-values --set "worker.vm.runtimeClassName=${vm_class}" --timeout 10m
[ "$(helm_status)" = deployed ] || fail "the upgrade left the release $(helm_status)"
isolation_verdict isolated -vm
isolation_runtime "$vm_class" -vm
pass

# The docker namespace's admission rules on a real API server (docker_rules),
# after the step above since it needs that RuntimeClass by name: kind has no
# Kata, so no session starts. The Pod is the scheduler's, printed by
# docker-pod-shape.ts from the scheduler's own env. The scheduler's own check of
# this cluster, which runs a Pod of that shape, must then find it unfit.
step docker-rules
# On without an image, the upgrade stops before it changes the cluster.
if refused="$(helm upgrade "$RELEASE" "$root/deploy/helm/werft" \
  --namespace "$NAMESPACE" --reuse-values --set worker.vm.docker.enabled=true --timeout 10m 2>&1)"; then
  fail "docker without an image was let in"
fi
grep -qF 'worker.vm.docker.enabled needs worker.vm.docker.image' <<<"$refused" ||
  fail "docker without an image was refused otherwise: ${refused}"
[ "$(helm_status)" = deployed ] || fail "the refused upgrade left the release $(helm_status)"
helm upgrade "$RELEASE" "$root/deploy/helm/werft" \
  --namespace "$NAMESPACE" --reuse-values --set worker.vm.docker.enabled=true \
  --set worker.vm.docker.image=docker:29.10.2-dind@sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c \
  --timeout 10m
[ "$(helm_status)" = deployed ] || fail "the upgrade left the release $(helm_status)"
proxy_ip="$(k get service "${fullname}-egress-proxy" -o jsonpath='{.spec.clusterIP}')"
shape="$(
  eval "$(k get deploy "${fullname}-scheduler" -o json | jq -r '
    .spec.template.spec.containers[] | select(.name == "scheduler") | .env[]
    | select(has("value") and (.name | test("^[A-Z][A-Z0-9_]*$")))
    | "export \(.name)=\(.value | @sh)"')"
  cd "$root"
  bun packages/adapters/execution/kubernetes/src/docker-pod-shape.ts \
    --image "$PROBE_IMAGE" --proxy-address "$proxy_ip"
)" || fail "docker-pod-shape.ts printed no shape"
start="$(jq -r '.items[] | select(.kind == "ConfigMap") | "-n \(.metadata.namespace) configmap/\(.metadata.name)"' <<<"$shape")"
# shellcheck disable=SC2086 # two words and a name, all from the shape
kubectl get $start -o name || fail "the chart drew no start script ConfigMap the scheduler names (${start})"
docker_rules "$(jq -c '.items[] | select(.kind == "Pod")' <<<"$shape")" "${fullname}-docker-pods-"
# The same Pod asked for by the scheduler, on the worker image it launches.
scheduler_sa="system:serviceaccount:${NAMESPACE}:${fullname}-scheduler"
launched="$(k get deploy "${fullname}-scheduler" -o json |
  jq -r '.spec.template.spec.containers[0].env[] | select(.name == "WORKER_IMAGE") | .value')"
worker_rules "$(jq -c --arg image "$launched" '.items[] | select(.kind == "Pod")
  | (.spec.initContainers[], (.spec.containers[] | select(.name == "worker"))).image = $image' <<<"$shape")" docker
pod_security_words
# The check gives up after 240 seconds, and on its other Pod after 90 before
# that; the loop before it takes up to 30.
found=""
for _ in $(seq 1 390); do
  found="$(k exec deploy/postgres -- psql -U postgres -d sessions -Atc \
    "SELECT verdict, reason_codes, details FROM isolation_checks WHERE kind = 'docker' ORDER BY checked_at DESC LIMIT 1")"
  [ -z "$found" ] || break
  sleep 1
done
echo "the scheduler's Docker check: ${found}"
# On a runc class it is either refused by its start script or never ran.
grep -Eq '^(failed|unproven)\|.*(not_a_vm_runtime|no_kata_node)' <<<"$found" ||
  fail "the scheduler's Docker check did not close the gate for the missing VM runtime: ${found:-no result}"
# Off and with no image named, the namespace left behind refuses that same Pod.
# Labelled privileged again, it is the rules that answer and not Pod Security.
helm upgrade "$RELEASE" "$root/deploy/helm/werft" --namespace "$NAMESPACE" --reuse-values \
  --set worker.vm.docker.enabled=false --set worker.vm.docker.image= --timeout 10m
[ "$(helm_status)" = deployed ] || fail "turning docker off left the release $(helm_status)"
kubectl label namespace "${NAMESPACE}-docker" pod-security.kubernetes.io/enforce=privileged --overwrite
if refused="$(jq -c '.items[] | select(.kind == "Pod")' <<<"$shape" |
  kubectl create --dry-run=server -o name -f - 2>&1)"; then
  fail "the namespace docker left admits a docker container"
fi
grep -qF 'worker.vm.docker is off, so no Pod runs a docker container' <<<"$refused" ||
  fail "the namespace docker left refuses its Pod for another reason: ${refused}"
pass

fi # levels

echo
echo "k8s-smoke: every step passed (part ${part})"
