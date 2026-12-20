#!/usr/bin/env bash
# Attaches gVisor (runsc) to the nodes of a kind cluster and creates the two
# RuntimeClasses the chart's runtime values can name:
#
#   gvisor             the standard level: worker.runtimeClassName=gvisor
#   werft-vm-standin   the highest level: worker.vm.runtimeClassName=werft-vm-standin
#
# Both have handler runsc. kind on OrbStack has no /dev/kvm, so Kata or a
# microVM cannot run here: `werft-vm-standin` is a RuntimeClass with a
# different name over the same handler. It proves the path of the highest
# level (its own name on the Pod, its own isolation check Job), not a
# microVM's isolation; that is not verified by this script.
#
#   deploy/kind/runtimes.sh      attach runsc to every node, create the classes
#
# The cluster must exist before the chart is installed with these names: a Pod
# naming a RuntimeClass that is not there is not created. smoke.sh makes the
# cluster (up.sh creates it, then builds the images, then installs), so start
# it with an EXTRA_VALUES file naming the two classes and CLUSTER_NAME set,
# and run this script with the same CLUSTER_NAME as soon as `kind get
# clusters` lists the cluster, during the image build and before the install:
#
#   EXTRA_VALUES=<values naming the classes> CLUSTER_NAME=<name> deploy/kind/smoke.sh
#   CLUSTER_NAME=<name> deploy/kind/runtimes.sh      (from a second terminal)
#
# Do not run up.sh first and smoke.sh after: smoke.sh builds the images again,
# the worker image digest changes, and its upgrade-check stops with
# WORKER_IMAGE_RUNTIME is not set.
#
# Settings: CLUSTER_NAME (default werft-dev) and STATE_DIR, as up.sh's.
# GVISOR_URL (default the pinned release below) is the folder holding
# `<arch>/gvisor.tar.zstd`. Whatever it serves must match the sha512 pinned
# here for the node's architecture, or the script stops before a node gets
# anything from it. Needs curl, tar with zstd, shasum and docker on the host.
set -euo pipefail

# gVisor release 20261214.0. The sha512 of each bundle is the one published
# next to it (<GVISOR_URL>/<arch>/gvisor.tar.zstd.sha512 under
# https://storage.googleapis.com/gvisor/releases/release/20261214.0/) and was
# also computed from the downloaded bundle. To move to another release, change
# the three together.
GVISOR_RELEASE="20261214.0"
GVISOR_SHA512_X86_64="0017f87e94d855d103158a2d506933ba9ea047010d3edeaba5c8e93a6813a18c5fdb0e9e6c98b9605d8e8377244a121a9937eb0aec4154b4fa6d3c3bef6c51fb"
GVISOR_SHA512_AARCH64="f0432ea1927fa0a5bddb76678280c3d442cd52df64d22d6f5d5c19ba7945ac9d94e79d3047c349949e1e9d5bbf445006f0e7706cde395f3998b37e6d483becf3"

CLUSTER_NAME="${CLUSTER_NAME:-werft-dev}"
GVISOR_URL="${GVISOR_URL:-https://storage.googleapis.com/gvisor/releases/release/${GVISOR_RELEASE}}"
STATE_DIR="${STATE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/werft/kind/${CLUSTER_NAME}}"
export KUBECONFIG="${STATE_DIR}/kubeconfig"

if ! [[ "$CLUSTER_NAME" =~ ^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$ ]]; then
  echo "CLUSTER_NAME must be a kind cluster name, not '${CLUSTER_NAME}'" >&2
  exit 1
fi
clusters="$(kind get clusters)"
if ! grep -qx "$CLUSTER_NAME" <<<"$clusters"; then
  echo "no kind cluster named ${CLUSTER_NAME}; run deploy/kind/up.sh first" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cat >"$work/runsc.toml" <<'EOF'
[runsc_config]
  systemd-cgroup = "true"
EOF
cat >"$work/containerd-runsc.toml" <<'EOF'

[plugins."io.containerd.grpc.v1.cri".containerd.runtimes.runsc]
  runtime_type = "io.containerd.runsc.v1"
[plugins."io.containerd.grpc.v1.cri".containerd.runtimes.runsc.options]
  TypeUrl = "io.containerd.runsc.v1.options"
  ConfigPath = "/etc/containerd/runsc.toml"
EOF

for node in $(kind get nodes --name "$CLUSTER_NAME"); do
  arch="$(docker exec "$node" uname -m)"
  case "$arch" in
    x86_64) want="$GVISOR_SHA512_X86_64" ;;
    aarch64) want="$GVISOR_SHA512_AARCH64" ;;
    *) echo "node ${node}: no gVisor bundle for ${arch}" >&2; exit 1 ;;
  esac
  bundle="$work/${arch}"
  mkdir -p "$bundle"
  curl -fsSL -o "$bundle/gvisor.tar.zstd" "${GVISOR_URL}/${arch}/gvisor.tar.zstd"
  got="$(shasum -a 512 "$bundle/gvisor.tar.zstd")"
  got="${got%% *}"
  if [ "$got" != "$want" ]; then
    echo "node ${node}: the gVisor bundle for ${arch} is not the pinned release ${GVISOR_RELEASE} (sha512 ${got})" >&2
    exit 1
  fi
  echo "gvisor.tar.zstd: sha512 matches the pinned release ${GVISOR_RELEASE} (${arch})"
  mkdir -p "$bundle/out"
  tar --zstd -xf "$bundle/gvisor.tar.zstd" -C "$bundle/out"

  tar -C "$bundle/out" -cf - . | docker exec -i "$node" tar -C /usr/local/bin -xf -
  docker exec "$node" runsc --version
  docker exec -i "$node" cp /dev/stdin /etc/containerd/runsc.toml <"$work/runsc.toml"
  # An append once: a second run must not declare the runtime twice.
  if ! docker exec "$node" grep -q 'runtimes.runsc\]' /etc/containerd/config.toml; then
    docker exec -i "$node" tee -a /etc/containerd/config.toml <"$work/containerd-runsc.toml" >/dev/null
  fi
  docker exec "$node" systemctl restart containerd
done

for class in gvisor werft-vm-standin; do
  kubectl apply -f - <<EOF
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: ${class}
handler: runsc
EOF
done
