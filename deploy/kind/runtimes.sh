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
# The cluster must exist (up.sh makes it) before the chart is installed with
# these names: a Pod naming a RuntimeClass that is not there is not created.
# Run up.sh once, this script, then smoke.sh with REUSE_CLUSTER=1 and an
# EXTRA_VALUES file naming the two classes.
#
# Settings: CLUSTER_NAME (default werft-dev) and STATE_DIR, as up.sh's.
# GVISOR_URL (default the latest official release) is the folder holding
# `<arch>/gvisor.tar.zstd` and its `.sha512`; the bundle is checked against
# that sha512 before a node gets anything from it. Needs curl, tar with zstd,
# shasum and docker on the host.
set -euo pipefail

CLUSTER_NAME="${CLUSTER_NAME:-werft-dev}"
GVISOR_URL="${GVISOR_URL:-https://storage.googleapis.com/gvisor/releases/release/latest}"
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
    x86_64 | aarch64) ;;
    *) echo "node ${node}: no gVisor bundle for ${arch}" >&2; exit 1 ;;
  esac
  bundle="$work/${arch}"
  mkdir -p "$bundle"
  curl -fsSL -o "$bundle/gvisor.tar.zstd" "${GVISOR_URL}/${arch}/gvisor.tar.zstd"
  curl -fsSL -o "$bundle/gvisor.tar.zstd.sha512" "${GVISOR_URL}/${arch}/gvisor.tar.zstd.sha512"
  (cd "$bundle" && shasum -a 512 -c gvisor.tar.zstd.sha512)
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
