#!/usr/bin/env bash
# A kind cluster with KWOK fake nodes, for scripts/seat-load/fake-workers.ts
# --backend kubernetes: the scheduler's Pods, nonce Secrets and PVCs are real
# API objects, kube-scheduler places them, and KWOK marks them Running on
# nodes that run nothing.
#
#   scripts/seat-load/kwok-up.sh <werft-scale-name> <kubeconfig path> [nodes 500] [volumes 3000]
#
# The kubeconfig is written to the path given, never merged into
# ~/.kube/config. Volumes are static hostPath PVs of a no-provisioner
# StorageClass that binds at once: a fake node cannot run a provisioner's
# helper Pod. Each node offers 8 CPUs, 30Gi and 100Gi of disk: six default
# worker Pods. Run again on a live cluster it re-applies, but a node's
# status only takes on a fresh node: delete the fake nodes first.
# Take it down with: kind delete cluster --name <werft-scale-name>
set -euo pipefail

name="${1:-}"
kubeconfig="${2:-}"
nodes="${3:-500}"
volumes="${4:-3000}"
KWOK_VERSION=v0.7.0
case "$name" in
  werft-scale-*) ;;
  *) echo "kwok-up: the cluster name must start with werft-scale-" >&2; exit 2 ;;
esac
if [ -z "$kubeconfig" ]; then
  echo "kwok-up: give the kubeconfig path to write" >&2
  exit 2
fi

if ! grep -qx "$name" <<<"$(kind get clusters)"; then
  kind create cluster --name "$name" --kubeconfig "$kubeconfig" --wait 180s
fi
k() { kubectl --kubeconfig "$kubeconfig" "$@"; }

release="https://github.com/kubernetes-sigs/kwok/releases/download/${KWOK_VERSION}"
k apply -f "${release}/kwok.yaml"
k apply -f "${release}/stage-fast.yaml"
k -n kube-system rollout status deployment/kwok-controller --timeout=180s

k create namespace werft-scale --dry-run=client -o yaml | k apply -f -
k apply -f - <<'YAML'
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: werft-scale-static
provisioner: kubernetes.io/no-provisioner
volumeBindingMode: Immediate
YAML

batch() {
  local from="$1" to="$2" kind="$3" i
  for ((i = from; i < to; i++)); do
    if [ "$kind" = node ]; then
      printf -- '---\napiVersion: v1\nkind: Node\nmetadata:\n  name: kwok-node-%d\n  annotations:\n    node.alpha.kubernetes.io/ttl: "0"\n    kwok.x-k8s.io/node: fake\n  labels:\n    type: kwok\n    kubernetes.io/hostname: kwok-node-%d\nstatus:\n  allocatable: {cpu: "8", memory: 30Gi, ephemeral-storage: 100Gi, pods: "110"}\n  capacity: {cpu: "8", memory: 32Gi, ephemeral-storage: 100Gi, pods: "110"}\n  nodeInfo: {architecture: amd64, kubeletVersion: fake, operatingSystem: linux}\n  phase: Running\n' "$i" "$i"
    else
      printf -- '---\napiVersion: v1\nkind: PersistentVolume\nmetadata:\n  name: werft-scale-pv-%d\nspec:\n  capacity: {storage: 10Gi}\n  accessModes: [ReadWriteOnce]\n  persistentVolumeReclaimPolicy: Retain\n  storageClassName: werft-scale-static\n  hostPath: {path: /tmp/werft-scale/%d}\n' "$i" "$i"
    fi
  done
}
for ((start = 0; start < nodes; start += 100)); do
  batch "$start" $((start + 100 < nodes ? start + 100 : nodes)) node | k apply -f - >/dev/null
done
for ((start = 0; start < volumes; start += 250)); do
  batch "$start" $((start + 250 < volumes ? start + 250 : volumes)) pv | k apply -f - >/dev/null
done
k wait --for=condition=Ready node -l type=kwok --timeout=300s >/dev/null
echo "kwok-up: $(k get nodes -l type=kwok --no-headers | wc -l | tr -d ' ') fake nodes, $(k get pv --no-headers | wc -l | tr -d ' ') volumes in $name"
