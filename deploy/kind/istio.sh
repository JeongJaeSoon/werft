#!/usr/bin/env bash
# Whether worker and egress-proxy Pods stay out of an Istio mesh on a real
# cluster (CI workflow k8s-istio.yml). The chart labels them
# sidecar.istio.io/inject=false and istio.io/dataplane-mode=none; this checks
# that an injector that does run leaves them alone.
#
#   1. install   up.sh (fake model), then Istio's minimal profile with
#                istioctl, and istio-injection=enabled on the release and
#                worker namespaces.
#   2. injector  a plain Pod in an injected namespace is given istio-proxy
#                (server-side dry run): the injector is on, so a Pod below
#                without it was left out on purpose.
#   3. hooks     helm upgrade --reuse-values reruns the hooks in the injected
#                namespaces: the isolation check, whose Pod carries the worker
#                labels, still says isolated (a sidecar would answer its
#                control address and make it unproven).
#   4. egress-proxy  rolled out again under injection: no istio-proxy, both
#                labels.
#   5. worker    a session's worker Pod, launched under injection: no
#                istio-proxy, both labels, and its turn completes.
#
#   deploy/kind/istio.sh        run all of it; delete the cluster and registry
#                               at the end if this run created them
#   deploy/kind/istio.sh down   delete them (up.sh down)
#
# Settings, besides up.sh's (REGISTRY_PORT, the CI mirror):
#   CLUSTER_NAME         default werft-istio
#   KEEP_CLUSTER=1       leave the cluster up for a look afterwards
#   ISTIO_PILOT_IMAGE    istiod's image, by digest (default docker.io's 1.32.2)
#   ISTIO_PROXY_IMAGE    the sidecar image the injector names, by digest
#   PROBE_IMAGE          busybox for the injector's plain Pod, by digest
#   istioctl on PATH, of the same version as the images.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
export CLUSTER_NAME="${CLUSTER_NAME:-werft-istio}"
export KIND_MODEL=fake
export NAMESPACE="${NAMESPACE:-werft}"
export RELEASE="${RELEASE:-werft}"
if ! [[ "$NAMESPACE" =~ ^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$ ]]; then
  echo "NAMESPACE must be a Kubernetes namespace name, not '${NAMESPACE}'" >&2
  exit 1
fi
export STATE_DIR="${STATE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/werft/kind/${CLUSTER_NAME}}"
export KUBECONFIG="${STATE_DIR}/kubeconfig"
ISTIO_PILOT_IMAGE="${ISTIO_PILOT_IMAGE:-docker.io/istio/pilot@sha256:4e01f68ed6978eb34384c30799a748f6b27f69201cb66e949e1dfef4486bcd9d}"
ISTIO_PROXY_IMAGE="${ISTIO_PROXY_IMAGE:-docker.io/istio/proxyv2@sha256:70a3c7ecfb675488d3466bcca2e0ed9594aafc46b487ac76e209f37ca3214024}"
PROBE_IMAGE="${PROBE_IMAGE:-busybox@sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662}"
API_PORT="${ISTIO_API_PORT:-13180}"
API="http://127.0.0.1:${API_PORT}"

if [ "${1:-}" = down ]; then
  exec "$here/up.sh" down
fi

# shellcheck source=lib.sh
. "$here/lib.sh"
kind_suite k8s-istio
fullname="$(kind_fullname)"
kind_claim_cluster

forward=""
auth="$STATE_DIR/istio-auth-header"
finish() {
  local status=$?
  [ -z "$forward" ] || kill "$forward" 2>/dev/null || true
  rm -f "$auth" "$auth.approve"
  if [ "$status" != 0 ] && [ -f "$KUBECONFIG" ]; then
    echo "== k8s-istio: state after the failure (step ${current:-none}, exit ${status})" >&2
    kubectl get pods -A -o wide >&2 || true
    kubectl -n istio-system logs deploy/istiod --tail=100 >&2 || true
  fi
  if [ -n "$created" ] && [ "${KEEP_CLUSTER:-}" != 1 ]; then
    "$here/up.sh" down || true
  fi
  exit "$status"
}
trap finish EXIT

# out_of_mesh <namespace> <pod>: fails unless the Pod has no istio-proxy
# container, init or not (1.31 and later inject it as a native sidecar), and
# carries both labels that keep it out.
out_of_mesh() {
  local spec
  spec="$(kubectl -n "$1" get pod "$2" -o json)"
  echo "$2 containers: $(jq -c '[.spec.initContainers[]?.name, .spec.containers[].name]' <<<"$spec")"
  echo "$2 mesh labels: $(jq -c '.metadata.labels | {"sidecar.istio.io/inject", "istio.io/dataplane-mode"}' <<<"$spec")"
  jq -e '[.spec.initContainers[]?.name, .spec.containers[].name] | index("istio-proxy") == null' <<<"$spec" >/dev/null ||
    fail "$2 in $1 was given an istio-proxy sidecar"
  jq -e '.metadata.labels["sidecar.istio.io/inject"] == "false" and
    .metadata.labels["istio.io/dataplane-mode"] == "none"' <<<"$spec" >/dev/null ||
    fail "$2 in $1 lacks the labels that keep it out of the mesh"
}

step install
began=$SECONDS
"$here/up.sh"
istioctl version --remote=false
istioctl install -y --set profile=minimal \
  --set "values.pilot.image=${ISTIO_PILOT_IMAGE}" \
  --set "values.global.proxy.image=${ISTIO_PROXY_IMAGE}" \
  --set "values.global.proxy_init.image=${ISTIO_PROXY_IMAGE}"
kubectl -n istio-system rollout status deploy/istiod --timeout=300s
worker_namespace="$(kind_worker_namespace)"
[ -n "$worker_namespace" ] || fail "the scheduler names no worker namespace"
for namespace in $(printf '%s\n' "$NAMESPACE" "$worker_namespace" | sort -u); do
  kubectl label namespace "$namespace" --overwrite istio-injection=enabled
done
echo "install took $((SECONDS - began))s"
pass

step injector
kubectl create namespace k8s-istio-control --dry-run=client -o yaml | kubectl apply -f - >/dev/null
kubectl label namespace k8s-istio-control --overwrite istio-injection=enabled >/dev/null
# istiod's rollout is done before its webhook Service has an endpoint; until
# then the API server refuses the Pod ("failed calling webhook").
deadline=$((SECONDS + 120))
until injected="$(kubectl -n k8s-istio-control run k8s-istio-control --image="$PROBE_IMAGE" \
  --restart=Never --dry-run=server -o json -- sleep 60)"; do
  [ "$SECONDS" -lt "$deadline" ] || fail "the sidecar injector webhook did not answer within 120s"
  sleep 3
done
echo "a plain Pod's containers: $(jq -c '[.spec.initContainers[]?.name, .spec.containers[].name]' <<<"$injected")"
jq -e '[.spec.initContainers[]?.name, .spec.containers[].name] | index("istio-proxy") != null' <<<"$injected" >/dev/null ||
  fail "the injector gave a plain Pod no istio-proxy: nothing below would be proven"
kubectl delete namespace k8s-istio-control --wait=false >/dev/null
pass

step hooks
helm upgrade "$RELEASE" "$here/../helm/werft" --namespace "$NAMESPACE" --reuse-values --timeout 10m
isolation_verdict isolated
check_pod="$(kubectl -n "$worker_namespace" get pods -l "job-name=${fullname}-isolation-check" -o jsonpath='{.items[0].metadata.name}')"
out_of_mesh "$worker_namespace" "$check_pod"
pass

step egress-proxy
k rollout restart "deploy/${fullname}-egress-proxy"
k rollout status "deploy/${fullname}-egress-proxy" --timeout=300s
proxy_pod="$(k get pods -l "app.kubernetes.io/component=egress-proxy" \
  --field-selector=status.phase=Running -o jsonpath='{.items[0].metadata.name}')"
out_of_mesh "$NAMESPACE" "$proxy_pod"
pass

step worker
{ set +x; } 2>/dev/null
umask 077
# shellcheck source=release-key.sh
. "$here/release-key.sh"
k port-forward --address 127.0.0.1 "svc/${fullname}-api" "${API_PORT}:3000" >"$STATE_DIR/istio-port-forward.log" 2>&1 &
forward=$!
for _ in $(seq 1 30); do
  kill -0 "$forward" 2>/dev/null || fail "kubectl port-forward on ${API_PORT} exited; set ISTIO_API_PORT"
  grep -q "Forwarding from" "$STATE_DIR/istio-port-forward.log" &&
    curl -s -o /dev/null "$API/healthz" && break
  sleep 1
done
kind_release_key "$API" "$auth" || fail "the check's agent was not released"
body="$(jq -nc --arg r "$KIND_RELEASE_ID" '{agent_release_id: $r, repository_id: "sample-app",
  message: ("GATE-SPEC " + ({id: "k8s-istio", steps: [], final: "istio done"} | tojson))}')"
sid="$(curl -sS --fail-with-body "$API/v1/sessions" -H @"$auth" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(openssl rand -hex 16)" -d "$body" | jq -r .session_id)"
echo "session ${sid}"
pod=""
turn=""
for _ in $(seq 1 600); do
  if [ -z "$pod" ]; then
    pod="$(kubectl -n "$worker_namespace" get pods -l "werft.session-id=${sid}" -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
    [ -z "$pod" ] || out_of_mesh "$worker_namespace" "$pod"
  fi
  turn="$(curl -sS --fail-with-body "$API/v1/sessions/${sid}/turns/1" -H @"$auth" | jq -r .status)"
  case "$turn" in completed | failed | interrupted | cancelled | outcome_unknown) break ;; esac
  sleep 1
done
[ -n "$pod" ] || fail "no worker Pod ran session ${sid}"
echo "turn 1: ${turn}"
[ "$turn" = completed ] || fail "turn 1 ended ${turn:-nowhere} with the worker out of the mesh"
pass
