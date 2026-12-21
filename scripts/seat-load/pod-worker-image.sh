#!/usr/bin/env bash
# Builds the light worker image of the kind light-Pod measurements
# (pod-worker.ts) and loads it into every node of a kind cluster; nothing is
# pushed to any registry. Prints the chart values that point the scheduler's
# worker Pods at it, by the digest the nodes hold it under (the chart pins
# images by digest).
#
#   scripts/seat-load/pod-worker-image.sh [kind cluster, default werft-dev]
#
# The image file is named pod-worker.Dockerfile, not Dockerfile, so that
# ci-plan.sh (any path with /Dockerfile in it is a k8s-smoke image) and
# tests/ci-images.test.ts (apps/*/Dockerfile) do not take it for a shipped one.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
cluster="${1:-werft-dev}"
repository="docker.io/library/werft-pod-worker"
tag="${repository}:measure"

# The worker image's own pinned Bun, so the two run the same runtime.
bun_image="$(sed -n 's/^ARG BUN_IMAGE=//p' "$root/apps/worker/Dockerfile")"
[ -n "$bun_image" ] || {
  echo "no ARG BUN_IMAGE in apps/worker/Dockerfile" >&2
  exit 1
}

context="$(mktemp -d)"
trap 'rm -rf "$context"' EXIT
bun build "$root/scripts/seat-load/pod-worker.ts" --target=bun \
  --outfile "$context/pod-worker.js" >/dev/null
docker build -q -f "$root/scripts/seat-load/pod-worker.Dockerfile" \
  --build-arg "BUN_IMAGE=$bun_image" -t "$tag" "$context" >/dev/null
kind load docker-image --name "$cluster" "$tag" >/dev/null

# A loaded image has its tag alone: a Pod naming it by digest finds nothing
# on the node and is sent to pull from Docker Hub. So each node also gets
# the name <repository>@<digest> for the image the tag points at.
digest=""
for node in $(kind get nodes --name "$cluster"); do
  found="$(docker exec "$node" ctr -n k8s.io images ls "name==${tag}" |
    awk 'NR == 2 { print $3 }')"
  [[ "$found" =~ ^sha256:[0-9a-f]{64}$ ]] || {
    echo "no digest for ${tag} on ${node}: '${found}'" >&2
    exit 1
  }
  [ -z "$digest" ] || [ "$digest" = "$found" ] || {
    echo "${node} holds ${tag} as ${found}, another node as ${digest}" >&2
    exit 1
  }
  digest="$found"
  docker exec "$node" ctr -n k8s.io images tag --force "$tag" \
    "${repository}@${digest}" >/dev/null
done
[ -n "$digest" ] || {
  echo "kind cluster ${cluster} has no nodes" >&2
  exit 1
}
echo "--set images.worker.repository=${repository} --set images.worker.digest=${digest}"
