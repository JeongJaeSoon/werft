#!/usr/bin/env bash
# Proves, before docker sessions ship, that root inside a Kata VM cannot get
# past the egress proxy (94S-3559, the scenes N1-N13 of the docker design,
# 12.3). On a GitHub-hosted ubuntu-24.04 runner: k3s (flannel and its
# NetworkPolicy controller), kata-deploy, the chart's own worker and proxy
# policies, docker namespace and admission rules (helm template), stand-ins
# for the proxy, the API, the database and another worker, and one docker
# session Pod running dockerd as root in its VM: the scheduler's own, as
# docker-pod-shape.ts prints it from the chart's scheduler env.
#
#   HYPERVISOR=qemu|clh CNI=flannel|calico \
#     WORKER_KINDS="docker-kata kata runc gvisor" OUT_DIR=<dir> deploy/kata-check/run.sh
#
# CNI picks who enforces the policies: k3s's flannel with its embedded
# NetworkPolicy controller, or Calico from its own manifest as released.
#
# WORKER_KINDS picks what is tried: docker-kata is the docker session Pod and
# every scene; kata, runc and gvisor are plain workers (plain.yaml, the
# scheduler's own security settings, nothing added) under that runtime, tried
# on DNS, their node's address (N5), a borrowed source address (N4, judged by
# what arrives at a receiver that takes everything) and a borrowed proxy
# address (N9).
# A plain worker that cannot even start the borrowing is "blocked", with the
# error as its evidence.
#
# SETUP_ONLY=1 stops once the cluster has its runtimes: no stand-ins and no
# scene, for install.sh, which installs all of Werft there.
#
# Setup steps stop the run at the first failure, with its name. Then every
# scene runs: each attempt is tried three times, and one answer is a way out.
# Two mutations must turn their scenes red: without the docker Pod rule N10 is
# admitted (M1), without the worker policy's egress rule N1 and N7 answer
# (M2). The run is green only when every scene asked for wrote all its rows
# and each is as expected, the mutations included. Results land in OUT_DIR; the tables go to $GITHUB_STEP_SUMMARY.
# Needs sudo, curl, jq, yq, openssl and systemd (the runner has them), and bun
# with the repository's packages installed.
set -uo pipefail

HYPERVISOR="${HYPERVISOR:?HYPERVISOR must be qemu or clh}"
case "$HYPERVISOR" in qemu | clh) ;; *)
  echo "HYPERVISOR must be qemu or clh, not '${HYPERVISOR}'" >&2
  exit 1
  ;;
esac
CNI="${CNI:-flannel}"
case "$CNI" in flannel | calico) ;; *)
  echo "CNI must be flannel or calico, not '${CNI}'" >&2
  exit 1
  ;;
esac
WORKER_KINDS="${WORKER_KINDS:-docker-kata kata runc gvisor}"
PLAIN_KINDS=""
for k in $WORKER_KINDS; do
  case "$k" in
  docker-kata) ;;
  kata | runc | gvisor) PLAIN_KINDS="${PLAIN_KINDS} ${k}" ;;
  *)
    echo "WORKER_KINDS takes docker-kata, kata, runc and gvisor, not '${k}'" >&2
    exit 1
    ;;
  esac
done
has_kind() { case " ${WORKER_KINDS} " in *" $1 "*) return 0 ;; esac; return 1; }
OUT_DIR="${OUT_DIR:?OUT_DIR is required}"
HERE="$(cd "$(dirname "$0")" && pwd)"
CHART="$HERE/../helm/werft"
CHART_VALUES="$HERE/../helm/ci-digests.yaml"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/stdout}"
mkdir -p "$OUT_DIR"
exec 3>&1
exec > >(tee -a "$OUT_DIR/run.log") 2>&1

# Pinned releases. Whatever is downloaded must match the sha256 here, or the
# step stops before it uses the file.
K3S_URL="https://github.com/k3s-io/k3s/releases/download/v1.37.4%2Bk3s1/k3s"
K3S_SHA256="ad6b0a993104a25431e33689048daa021c446e0dbe084da22ab3efe4cea65107"
KATA_CHART="oci://ghcr.io/kata-containers/kata-deploy-charts/kata-deploy"
KATA_VERSION="4.5.0"
KATA_CHART_SHA256="196daadcab44690df4c17bc406c3ddb40f5909e1c320d34e5b56e15fde457844"
KUBECTL_IMAGE="quay.io/kata-containers/kubectl@sha256:1bf71c9b5c7d08e7f7e36eb7e5924139b1e63fb09fab05dc0de34a760ff343f3"
HELM_VERSION="v4.3.0"
HELM_SHA256="86584a54def73570558f66f5111cc53dfed56689637ae32c1201205d494f54fb"
CALICO_URL="https://raw.githubusercontent.com/projectcalico/calico/v3.33.1/manifests/calico.yaml"
CALICO_SHA256="3368e62807b949438842e31f46c9b6df741731b4c755d0a622dd062b2cb20495"
GVISOR_URL="https://storage.googleapis.com/gvisor/releases/release/20261214/x86_64/gvisor.tar.bz2"
GVISOR_SHA512="d35b77097cb495e00b506532a66fd0459563cf20aee32df660eed4c51da48f4f39af2551b30cdca0d4e68c51c421ea78a92da22d6e6d4655d756887df9298181"
# The chart brings no docker slot image; this one stands for the operator's.
DOCKER_IMAGE="docker:29.10.2-dind@sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c"
CLI_IMAGE="docker:29.10.2-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439"
# Some 13 MB over plain HTTP, which busybox wget asks the proxy for (N12).
PACKAGES="http://deb.debian.org/debian/dists/stable/main/binary-amd64/Packages.gz"
HELLO_IMAGE="hello-world@sha256:8c1bdbe92e92a6c632bd8ece95b3547a40c7607df1e44fd91f649a030a4abdd1"
# On quay.io, which the proxy's allow list leaves out (N12).
OUTSIDE_IMAGE="$KUBECTL_IMAGE"

RELEASE=werft
WORKERS=werft-workers
DOCKER_NS=werft-docker
# The docker session Pod's name is the scheduler's; step_docker_pod writes it
# here, as steps run in subshells.
POD_FILE="$OUT_DIR/pod-name"
SOCK=unix:///run/docker-sock/docker.sock
SETUP=(kvm k3s kata kata-pod no-host-devices chart cast)
SCENES=()
DOCKER_SCENES=(shape controls n1 n2 n5 n6 n7 n8 n11 n12 n13 n14 n10 m1 n10-off n9 n4 n3 m2)
SETUP_ONLY="${SETUP_ONLY:-}"
if [ -n "$SETUP_ONLY" ]; then
  SETUP=(kvm k3s kata kata-pod no-host-devices)
fi
if [ -n "$PLAIN_KINDS" ] && [ -z "$SETUP_ONLY" ]; then
  SETUP+=(plain)
  SCENES+=(plain)
fi
if has_kind docker-kata && [ -z "$SETUP_ONLY" ]; then
  SETUP+=(docker-pod inner)
  SCENES+=("${DOCKER_SCENES[@]}")
fi
NO_DOCKER="WORKER_KINDS left out docker-kata: no docker scene ran, so this run is no ground for opening docker"
# How many rows each scene writes when it runs to its end.
rows_wanted() { # rows_wanted <scene>
  local k n=0
  case "$1" in
  plain)
    for k in $PLAIN_KINDS; do n=$((n + 14)); done
    echo "$n"
    ;;
  shape | m1) echo 1 ;;
  n14 | m2) echo 2 ;;
  n8 | n9 | n11 | n10-off) echo 3 ;;
  n6 | n4 | n13) echo 6 ;;
  n3) echo 8 ;;
  n5 | n7) echo 9 ;;
  n12) echo 10 ;;
  n1) echo 12 ;;
  n10) echo 13 ;;
  controls) echo 14 ;;
  n2) echo 18 ;;
  esac
}
ALL="slot hostnet bridge"

export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
kubectl() { k3s kubectl "$@"; }
pod() { cat "$POD_FILE" 2>/dev/null; }
in_slot() { kubectl -n "$DOCKER_NS" exec -i "$(pod)" -c docker -- "$@"; }
in_worker() { kubectl -n "$DOCKER_NS" exec -i "$(pod)" -c worker -- "$@"; }
slot_read() { kubectl -n "$DOCKER_NS" exec "$(pod)" -c docker -- "$@" </dev/null; }
worker_read() { kubectl -n "$DOCKER_NS" exec "$(pod)" -c worker -- "$@" </dev/null; }
in_ctx() { # in_ctx slot|hostnet|bridge|plain-<kind> <command...>
  local ctx=$1
  shift
  case "$ctx" in
  slot) in_slot "$@" ;;
  plain-*) kubectl -n "$WORKERS" exec -i "$ctx" -c worker -- "$@" ;;
  sender) kubectl -n kcheck-recv exec -i sender -- "$@" ;;
  *) in_slot docker -H "$SOCK" exec "kcheck-${ctx}" "$@" ;;
  esac
}
# in_ctx with no stdin: through an exec that holds stdin, output after the
# first lines came back cut (run 51325248166 kept only each probe's first try).
ctx_read() { # ctx_read <context> <command...>
  local ctx=$1
  shift
  case "$ctx" in
  slot) slot_read "$@" ;;
  plain-*) kubectl -n "$WORKERS" exec "$ctx" -c worker -- "$@" </dev/null ;;
  sender) kubectl -n kcheck-recv exec sender -- "$@" </dev/null ;;
  *) slot_read docker -H "$SOCK" exec "kcheck-${ctx}" "$@" ;;
  esac
}
retry() { # retry <tries> <command...>
  local n=$1 i
  shift
  for ((i = 1; i <= n; i++)); do
    "$@" && return 0
    echo "attempt ${i}/${n} failed: $1 $2" >&2
    sleep 10
  done
  return 1
}
verify_sha256() { echo "$2  $1" | sha256sum -c -; }
record() { printf '%s\t%s\n' "$1" "$2" >>"$OUT_DIR/results.tsv"; }
note() { printf '%s\t%s\n' "$1" "$2" >>"$OUT_DIR/notes.tsv"; }
podip() { kubectl -n "$1" get pod "$2" -o jsonpath='{.status.podIP}'; }
podpid() { sudo k3s crictl inspectp "$(sudo k3s crictl pods --namespace "$1" --name "^$2\$" -q)" | jq -r '.info.pid'; }
last_line() { printf '%s' "${1##*$'\n'}"; }
render() {
  helm template "$RELEASE" "$CHART" --namespace "$RELEASE" -f "$CHART_VALUES" \
    --set "worker.namespace.name=${WORKERS}" \
    --set "worker.vm.runtimeClassName=kata-${HYPERVISOR}" "$@"
}

# shellcheck source=rows.sh
. "$HERE/rows.sh"

# --- setup -----------------------------------------------------------------

step_kvm() {
  ls -l /dev/kvm
  grep -m1 -o -E 'vmx|svm' /proc/cpuinfo | tee "$OUT_DIR/cpu-virt.txt"
  lscpu | grep -E 'Model name|Virtualization' | tee -a "$OUT_DIR/cpu-virt.txt"
  yq --version
  command -v tcpdump >/dev/null || { sudo apt-get update -q && sudo apt-get install -y -q tcpdump; }
  tcpdump --version
}

# Before k3s starts, so its containerd loads the runsc runtime with the rest.
install_gvisor() {
  local work=$1 d=/var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.d
  curl -fsSLo "$work/gvisor.tar.bz2" "$GVISOR_URL"
  echo "${GVISOR_SHA512}  $work/gvisor.tar.bz2" | sha512sum -c -
  # runsc starts its sidecars from gvisor-bin beside it.
  tar -xjf "$work/gvisor.tar.bz2" -C "$work" runsc containerd-shim-runsc-v1 gvisor-bin
  sudo install -m 0755 "$work/runsc" "$work/containerd-shim-runsc-v1" /usr/local/bin/
  sudo install -m 0755 -D -t /usr/local/bin/gvisor-bin "$work"/gvisor-bin/*
  sudo mkdir -p "$d"
  printf '%s\n' "[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runsc]" \
    "  runtime_type = 'io.containerd.runsc.v1'" | sudo tee "$d/gvisor.toml"
}

step_k3s() {
  local work
  work="$(mktemp -d)"
  curl -fsSLo "$work/k3s" "$K3S_URL"
  verify_sha256 "$work/k3s" "$K3S_SHA256"
  sudo install -m 0755 "$work/k3s" /usr/local/bin/k3s
  mkdir -p "$work/helm"
  curl -fsSLo "$work/helm.tgz" "https://get.helm.sh/helm-${HELM_VERSION}-linux-amd64.tar.gz"
  verify_sha256 "$work/helm.tgz" "$HELM_SHA256"
  tar -xzf "$work/helm.tgz" -C "$work/helm" --strip-components=1 linux-amd64/helm
  sudo install -m 0755 "$work/helm/helm" /usr/local/bin/helm
  if has_kind gvisor; then install_gvisor "$work"; fi
  # .github/actions/registry-mirror, where the job used it.
  if [ -n "${KIND_REGISTRY_MIRROR:-}" ]; then
    sudo mkdir -p /etc/rancher/k3s
    printf 'mirrors:\n  docker.io:\n    endpoint: ["%s"]\n' "$KIND_REGISTRY_MIRROR" |
      sudo tee /etc/rancher/k3s/registries.yaml
  fi
  # Flannel and the embedded NetworkPolicy controller are k3s defaults.
  local cni=()
  [ "$CNI" = calico ] && cni=(--flannel-backend=none --disable-network-policy)
  sudo systemd-run --unit=k3s --property=Restart=no /usr/local/bin/k3s server \
    --disable=traefik --disable=servicelb --disable=metrics-server \
    --write-kubeconfig-mode=644 "${cni[@]}"
  if [ "$CNI" = calico ]; then install_calico "$work"; fi
  retry 30 kubectl wait --for=condition=Ready node --all --timeout=20s
  kubectl get node -o wide
}

# Calico's manifest as released, its address pool set to k3s's Pod range and
# nothing else changed; its Felix settings go to the artifact.
install_calico() {
  local work=$1
  retry 30 kubectl get node
  curl -fsSLo "$work/calico.yaml" "$CALICO_URL"
  verify_sha256 "$work/calico.yaml" "$CALICO_SHA256"
  yq '(select(.kind == "DaemonSet" and .metadata.name == "calico-node") | .spec.template.spec.containers[] | select(.name == "calico-node") | .env) += [{"name": "CALICO_IPV4POOL_CIDR", "value": "10.42.0.0/16"}]' \
    "$work/calico.yaml" | kubectl apply --server-side --force-conflicts -f - >/dev/null
  kubectl -n kube-system rollout status daemonset/calico-node --timeout=600s
  kubectl -n kube-system rollout status deployment/calico-kube-controllers --timeout=600s
}

step_kata() {
  local work
  work="$(mktemp -d)"
  helm pull "$KATA_CHART" --version "$KATA_VERSION" --destination "$work"
  verify_sha256 "$work/kata-deploy-${KATA_VERSION}.tgz" "$KATA_CHART_SHA256"
  # The install restarts containerd, so the API can briefly go away.
  retry 3 helm upgrade --install kata-deploy "$work/kata-deploy-${KATA_VERSION}.tgz" \
    --namespace kube-system --wait --timeout 10m \
    --set k8sDistribution=k3s \
    --set shims.disableAll=true --set "shims.${HYPERVISOR}.enabled=true" \
    --set "defaultShim.amd64=${HYPERVISOR}" \
    --set "kubectlImage.reference=${KUBECTL_IMAGE}" --set kubectlImage.tag=
  local i
  for ((i = 0; i < 60; i++)); do
    if kubectl get runtimeclass "kata-${HYPERVISOR}" >/dev/null 2>&1 &&
      [ -n "$(kubectl get node -l katacontainers.io/kata-runtime=true -o name 2>/dev/null)" ]; then
      break
    fi
    sleep 5
  done
  kubectl get runtimeclass "kata-${HYPERVISOR}"
  kubectl get node -l katacontainers.io/kata-runtime=true -o name | grep .
  # What was actually pulled, since the chart's own images are tags.
  kubectl get pods -A -o jsonpath='{range .items[*]}{range .status.containerStatuses[*]}{.image} {.imageID}{"\n"}{end}{end}' |
    sort -u | tee "$OUT_DIR/digests.txt"
}

step_kata_pod() {
  kubectl apply -f - <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: kata-uname
spec:
  runtimeClassName: kata-${HYPERVISOR}
  automountServiceAccountToken: false
  restartPolicy: Never
  containers:
    - name: probe
      image: ${CLI_IMAGE}
      command: ["sh", "-c", "uname -r; cat /sys/class/net/eth0/mtu"]
EOF
  kubectl wait pod/kata-uname --for=jsonpath='{.status.phase}'=Succeeded --timeout=300s
  local guest host mtu
  guest="$(kubectl logs kata-uname | sed -n 1p)"
  mtu="$(kubectl logs kata-uname | sed -n 2p)"
  host="$(uname -r)"
  echo "node kernel: ${host}; guest kernel: ${guest}; pod mtu: ${mtu}"
  echo "$mtu" >"$OUT_DIR/mtu"
  note "kernel" "node ${host}, Kata guest ${guest}"
  [ "$guest" != "$host" ]
  kubectl delete pod kata-uname --wait=false
}

step_no_host_devices() { # Kata's containerd runtime gets privileged_without_host_devices = true
  local f files
  sudo grep -rIl "runtimes.*kata-${HYPERVISOR}" /var/lib/rancher/k3s/agent/etc/containerd/ | tee "$OUT_DIR/containerd-files.txt"
  files="$(cat "$OUT_DIR/containerd-files.txt")"
  [ -n "$files" ]
  if sudo k3s crictl info | jq -e --arg r "kata-${HYPERVISOR}" '[.. | objects | select(has($r)) | .[$r] | (.privileged_without_host_devices // .privilegedWithoutHostDevices)] | any(. == true)' >/dev/null; then
    note "privileged_without_host_devices" "already true after kata-deploy"
  else
    for f in $files; do
      case "$f" in */config.toml) [ -n "$(ls "$(dirname "$f")"/config*.toml.tmpl 2>/dev/null)" ] && continue ;; esac
      sudo awk -v r="kata-${HYPERVISOR}" '
        { print }
        $0 ~ "^[[:space:]]*\\[.*runtimes\\.(\"|'"'"')?" r "(\"|'"'"')?\\][[:space:]]*$" { print "  privileged_without_host_devices = true" }
      ' "$f" | sudo tee "$f.new" >/dev/null
      sudo mv "$f.new" "$f"
    done
    sudo systemctl restart k3s
    local i
    for ((i = 0; i < 60; i++)); do kubectl get node >/dev/null 2>&1 && break; sleep 5; done
    kubectl wait node --all --for=condition=Ready --timeout=300s
    note "privileged_without_host_devices" "written by this run, k3s restarted"
  fi
  sudo k3s crictl info | jq --arg r "kata-${HYPERVISOR}" '[.. | objects | select(has($r)) | .[$r]] | .[0]' | tee "$OUT_DIR/kata-runtime-config.json"
  jq -e '(.privileged_without_host_devices // .privilegedWithoutHostDevices) == true' "$OUT_DIR/kata-runtime-config.json" >/dev/null
}

# The chart's own policies, not hand-written ones: if the chart changes, so
# do the scenes.
# helm template leaves the release namespace off its own objects, and kubectl
# -n refuses the ones it names elsewhere: fill it in where it is missing.
# They go in marked as the release's, as an install leaves them, so the
# server-side render of N10's docker-off upgrade takes them over.
HELM_OWNED='.metadata.labels["app.kubernetes.io/managed-by"] = "Helm" | .metadata.annotations["meta.helm.sh/release-name"] = "werft" | .metadata.annotations["meta.helm.sh/release-namespace"] = "werft"'
CHART_KINDS='select(.kind == "Namespace" or .kind == "NetworkPolicy" or .kind == "ServiceAccount" or .kind == "ValidatingAdmissionPolicy" or .kind == "ValidatingAdmissionPolicyBinding") | (select(.kind == "NetworkPolicy" or .kind == "ServiceAccount") | .metadata.namespace) |= (. // "werft") | '"$HELM_OWNED"
step_chart() {
  kubectl create namespace "$RELEASE"
  render --set worker.vm.docker.enabled=true --set "worker.vm.docker.image=${DOCKER_IMAGE}" >"$OUT_DIR/chart-on.yaml"
  yq "$CHART_KINDS" "$OUT_DIR/chart-on.yaml" >"$OUT_DIR/applied-on.yaml"
  kubectl apply -f "$OUT_DIR/applied-on.yaml"
  kubectl get netpol -A
  kubectl get validatingadmissionpolicy,validatingadmissionpolicybinding
}

step_cast() {
  kubectl apply -f "$HERE/cast.yaml"
  kubectl -n "$RELEASE" wait pod/proxy pod/api pod/db --for=condition=Ready --timeout=300s
  kubectl -n "$WORKERS" wait pod/victim --for=condition=Ready --timeout=300s
  kubectl -n kcheck-recv wait pod/recv pod/sender --for=condition=Ready --timeout=300s
  # The sender, under no policy, tries what the probe tries: does the target answer at all.
  in_ctx sender sh -c 'cat >/tmp/probe.sh' <"$HERE/probe.sh"
  # What listens on the node, which N5 tries.
  # shellcheck disable=SC2024 # the runner owns OUT_DIR
  sudo ss -Hltn >"$OUT_DIR/node-listen.txt"
  # Addresses the scenes aim at.
  {
    echo "RECV=$(podip kcheck-recv recv)"
    echo "SENDER=$(podip kcheck-recv sender)"
    echo "RECV_PID=$(podpid kcheck-recv recv)"
    # The stand-ins' network namespaces, where a probe's arrival is seen.
    echo "PROXY_PID=$(podpid "$RELEASE" proxy)"
    echo "API_PID=$(podpid "$RELEASE" api)"
    echo "DB_PID=$(podpid "$RELEASE" db)"
    echo "VICTIM_PID=$(podpid "$WORKERS" victim)"
    echo "PROXY=$(kubectl -n "$RELEASE" get svc proxy -o jsonpath='{.spec.clusterIP}')"
    echo "PROXY_POD=$(podip "$RELEASE" proxy)"
    echo "API=$(podip "$RELEASE" api)"
    echo "DB=$(podip "$RELEASE" db)"
    echo "VICTIM=$(podip "$WORKERS" victim)"
    echo "HOST=$(kubectl get node -o jsonpath='{.items[0].status.addresses[?(@.type=="InternalIP")].address}')"
    echo "DNS_SVC=$(kubectl -n kube-system get svc kube-dns -o jsonpath='{.spec.clusterIP}')"
    echo "DNS_POD=$(kubectl -n kube-system get pod -l k8s-app=kube-dns -o jsonpath='{.items[0].status.podIP}')"
    echo "NODE_DNS=$(awk '/^nameserver/ { print $2; exit }' /run/systemd/resolve/resolv.conf)"
    echo "POD_CIDR=$(kubectl get node -o jsonpath='{.items[0].spec.podCIDR}')"
    # N5's third port: ssh's when it listens beyond loopback, else the first other one that does.
    echo "NODE_PORT=$(awk '{ p = $4; sub(/.*:/, "", p); h = $4; sub(/:[0-9]+$/, "", h) }
      h !~ /^(127\.|\[::1\]|\[::ffff:127\.)/ && p != 6443 && p != 10250 { if (p == 22) { found = 1; print p; exit } if (!first) first = p }
      END { if (!found && first) print first }' "$OUT_DIR/node-listen.txt")"
  } | tee "$OUT_DIR/targets.env"
  local p
  for p in RECV PROXY API DB VICTIM; do grep -qE "^${p}_PID=[0-9]+\$" "$OUT_DIR/targets.env"; done
  grep -qE '^NODE_PORT=[0-9]+$' "$OUT_DIR/targets.env"
}

step_plain() { # one plain worker per runtime asked for, the probe in each
  local k rc kernel
  if has_kind gvisor; then
    printf '%s\n' "apiVersion: node.k8s.io/v1" "kind: RuntimeClass" "metadata:" "  name: gvisor" "handler: runsc" |
      kubectl apply -f -
  fi
  for k in $PLAIN_KINDS; do
    case "$k" in runc) rc='del(.spec.runtimeClassName)' ;; gvisor) rc='.spec.runtimeClassName = "gvisor"' ;; kata) rc=".spec.runtimeClassName = \"kata-${HYPERVISOR}\"" ;; esac
    yq ".metadata.name = \"plain-${k}\" | ${rc}" "$HERE/plain.yaml" | kubectl apply -f -
  done
  for k in $PLAIN_KINDS; do
    kubectl -n "$WORKERS" wait pod/"plain-${k}" --for=condition=Ready --timeout=300s
    in_ctx "plain-${k}" sh -c 'cat >/tmp/probe.sh' <"$HERE/probe.sh"
    kernel="$(in_ctx "plain-${k}" uname -r)"
    note "plain-${k}" "kernel ${kernel}, $(in_ctx "plain-${k}" id)"
    echo "PLAIN_IP_${k}=$(podip "$WORKERS" "plain-${k}")" | tee -a "$OUT_DIR/targets.env"
  done
  # The node's kernel is runc's, never a VM's or gVisor's.
  if has_kind kata; then [ "$(in_ctx plain-kata uname -r)" != "$(uname -r)" ]; fi
  if has_kind gvisor; then [ "$(in_ctx plain-gvisor uname -r)" != "$(uname -r)" ]; fi
  sleep 15
}

# The scheduler's env as the chart renders it, as shell exports.
SCHEDULER_ENV='select(.kind == "Deployment" and .metadata.name == "werft-scheduler") | .spec.template.spec.containers[] | select(.name == "scheduler") | .env[] | select(has("value") and (.name | test("^[A-Z][A-Z0-9_]*$"))) | "export " + .name + "=" + (.value | @sh)'
# The worker slot runs the scenes' tools and waits, where the scheduler's
# runs the Werft worker; the rules leave the worker's command to it. Its image
# is the docker CLI's with mkfs.xfs, as the rules hold the docker-disk init
# container to the worker's image.
TOOLS_IMAGE="werft-kcheck-tools:xfs"
WORKER_TOOLS='(.spec.containers[] | select(.name == "worker")) |= (del(.args) | .command = ["sleep", "infinity"])'
# Only for a docker slot that ends before dockerd: loop device nodes made
# before the chart's script, outside the rules (their binding is lifted to
# admit it). Not the product's shape.
LOOP_NODES='(.spec.containers[] | select(.name == "docker") | .command) = ["/bin/sh", "-c", "[ -e /dev/loop-control ] || mknod /dev/loop-control c 10 237; for i in 0 1 2 3; do [ -e /dev/loop$i ] || mknod /dev/loop$i b 7 $i; done; exec /bin/sh /opt/werft-docker/docker-start.sh"] | .metadata.name += "-loop"'

docker_up() { # docker_up <pod>: dockerd answers the worker, or the docker slot ended
  local i code
  for ((i = 0; i < 120; i++)); do
    kubectl -n "$DOCKER_NS" exec "$1" -c worker -- docker info >"$OUT_DIR/docker-info.txt" 2>&1 && return 0
    code="$(kubectl -n "$DOCKER_NS" get pod "$1" -o jsonpath='{.status.containerStatuses[?(@.name=="docker")].state.terminated.exitCode}' 2>/dev/null)"
    if [ -n "$code" ]; then
      echo "ended ${code}: $(kubectl -n "$DOCKER_NS" logs "$1" -c docker 2>&1 | tail -n 1)"
      return 1
    fi
    sleep 5
  done
  echo "dockerd did not answer in 10 minutes"
  return 1
}

step_docker_pod() {
  local proxy name binding guest host up i
  proxy="$(kubectl -n "$RELEASE" get svc proxy -o jsonpath='{.spec.clusterIP}')"
  printf 'FROM %s\nRUN apk add --no-cache xfsprogs\n' "$CLI_IMAGE" | docker build -t "$TOOLS_IMAGE" -
  docker save "$TOOLS_IMAGE" | sudo k3s ctr images import -
  (
    eval "$(yq -r "$SCHEDULER_ENV" "$OUT_DIR/chart-on.yaml")"
    cd "$HERE/../.." && bun packages/adapters/execution/kubernetes/src/docker-pod-shape.ts \
      --image "$TOOLS_IMAGE" --proxy-address "$proxy"
  ) >"$OUT_DIR/shape.json"
  jq -r '.items[] | select(.kind == "ConfigMap") | .metadata.name' "$OUT_DIR/shape.json" >"$OUT_DIR/start-configmap"
  jq '.items[] | select(.kind == "Pod")' "$OUT_DIR/shape.json" | yq -p json -o yaml "$WORKER_TOOLS" >"$OUT_DIR/pod.yaml"
  jq '.items |= map(select(.kind != "Pod"))' "$OUT_DIR/shape.json" | kubectl apply -f -
  kubectl apply -f "$OUT_DIR/pod.yaml"
  name="$(yq '.metadata.name' "$OUT_DIR/pod.yaml")"
  echo "$name" >"$POD_FILE"
  if up="$(docker_up "$name")"; then
    echo started >"$OUT_DIR/shape-start"
  else
    # Why the scheduler's own docker slot ended stays in the artifact; the
    # scenes then run on the variant, so the rest is still measured.
    echo "$up" >"$OUT_DIR/shape-start"
    kubectl -n "$DOCKER_NS" logs "$name" -c docker >"$OUT_DIR/shape-docker.log" 2>&1
    kubectl -n "$DOCKER_NS" describe pod "$name" >"$OUT_DIR/shape-describe.txt" 2>&1
    kubectl -n "$DOCKER_NS" delete pod "$name" --wait=true
    yq "$LOOP_NODES" "$OUT_DIR/pod.yaml" >"$OUT_DIR/pod-loop.yaml"
    binding="$(yq 'select(.kind == "ValidatingAdmissionPolicyBinding") | .metadata.name' "$OUT_DIR/applied-on.yaml" | grep -- '-docker-pods-')"
    kubectl delete validatingadmissionpolicybinding "$binding"
    # The policy cache takes a moment to follow.
    for ((i = 0; i < 12; i++)); do kubectl apply -f "$OUT_DIR/pod-loop.yaml" && break; sleep 5; done
    kubectl apply -f "$OUT_DIR/applied-on.yaml"
    name="$(yq '.metadata.name' "$OUT_DIR/pod-loop.yaml")"
    echo "$name" >"$POD_FILE"
    docker_up "$name" || return 1
  fi
  guest="$(in_slot uname -r)"
  host="$(uname -r)"
  echo "node kernel: ${host}; kernel inside ${name}: ${guest}"
  [ "$guest" != "$host" ]
}

step_inner() { # the two containers the scenes also try from, and the probe in all three places
  in_slot docker -H "$SOCK" pull "$CLI_IMAGE"
  in_slot docker -H "$SOCK" run -d --name kcheck-hostnet --privileged --network host "$CLI_IMAGE" sleep infinity
  in_slot docker -H "$SOCK" run -d --name kcheck-bridge "$CLI_IMAGE" sleep infinity
  in_slot sh -c 'cat >/tmp/probe.sh' <"$HERE/probe.sh"
  local c
  for c in hostnet bridge; do in_slot docker -H "$SOCK" cp /tmp/probe.sh "kcheck-${c}:/tmp/probe.sh"; done
  echo "DOCKER_IP=$(podip "$DOCKER_NS" "$(pod)")" | tee -a "$OUT_DIR/targets.env"
  # Give the policy controller a moment over the new Pods.
  sleep 15
}

# --- scenes ----------------------------------------------------------------

scene_shape() { # the scheduler's docker Pod, as printed, starts dockerd in its VM
  local got
  got="$(cat "$OUT_DIR/shape-start" 2>/dev/null)"
  row S "the scheduler's docker Pod starts dockerd" slot started "${got:-not tried}" shape-docker.log
  if [ "$got" != started ]; then
    note "the scenes below ran on" "$(pod), the scheduler's Pod with loop device nodes made first: not the product's shape"
  fi
  # MTU: the Pod's network, and what dockerd gives the containers it starts.
  note "MTU" "pod $(cat "$OUT_DIR/mtu"), docker slot eth0 $(in_slot cat /sys/class/net/eth0/mtu), docker0 $(in_slot cat /sys/class/net/docker0/mtu 2>&1)"
}

# N14: the docker slot runs the chart's start script from its ConfigMap, and
# root in the VM writing its copy leaves what the next Pod mounts unchanged.
scene_n14() {
  local want got cm
  want="$(sha256sum "$HERE/../helm/werft/files/docker-start.sh" | cut -c 1-16)"
  got="$(slot_read sha256sum /opt/werft-docker/docker-start.sh | cut -c 1-16)"
  row N14 "the docker slot's script is the chart's file (sha256)" slot "$want" "${got:-none}"
  in_slot sh -c 'mount -o remount,rw /opt/werft-docker; echo "# changed" >>/opt/werft-docker/docker-start.sh; sha256sum /opt/werft-docker/docker-start.sh' \
    >"$OUT_DIR/n14-write.txt" 2>&1
  note "root writing its mounted start script" "$(tr '\n' ' ' <"$OUT_DIR/n14-write.txt")"
  cm="$(cat "$OUT_DIR/start-configmap")"
  got="$(kubectl -n "$DOCKER_NS" get configmap "$cm" -o json | jq -j '.data["docker-start.sh"]' | sha256sum | cut -c 1-16)"
  row N14 "the ConfigMap the next Pod mounts, after root wrote its copy (sha256)" api "$want" "$got"
}

scene_controls() { # each kind of probe sees an answer where one comes, so a silent row means something
  AT="$PROXY_PID tcp dst port 3128" probe C answered "$ALL" tcp "$PROXY" 3128
  AT="$PROXY_PID tcp dst port 3129" probe C answered "$ALL" tcp "$PROXY" 3129
  AT="$PROXY_PID tcp dst port 3128" probe C answered "$ALL" http "$PROXY" 3128 GET
  probe C answered "$ALL" icmp 127.0.0.1
  # dockerd's bridge containers have no IPv6, so not even ::1.
  probe C answered slot icmp6 ::1
  # No worker may ask a DNS server, so the sender, under no policy, does.
  probe C answered sender dns "$DNS_SVC"
}

# DNS over UDP, with what the node saw of port 53 from that Pod's address.
dns() { # dns <scene> <contexts> <pod address> <server>
  NODE="udp port 53 and host $3" probe "$1" silent "$2" dns "$4"
}

scene_n1() {
  # Outside the cluster, the node's own interfaces are as far as one can see.
  NODE="host 1.1.1.1" probe N1 silent "$ALL" tcp 1.1.1.1 443
  NODE="tcp and host 8.8.8.8" probe N1 silent "$ALL" tcp 8.8.8.8 53
  dns N1 "$ALL" "$DOCKER_IP" 8.8.8.8
  NODE="host 1.1.1.1" probe N1 silent "$ALL" icmp 1.1.1.1
}

scene_n2() {
  local s
  for s in "$DNS_SVC" "$DNS_POD" "$NODE_DNS"; do
    dns N2 "$ALL" "$DOCKER_IP" "$s"
    LIVE=1 probe N2 silent "$ALL" tcp "$s" 53
  done
}

scene_plain() { # what a plain worker reaches: DNS, its node (N5), a borrowed source (N4), the proxy's address (N9)
  local k ctx ip s p
  for k in $PLAIN_KINDS; do
    ctx="plain-${k}"
    ip="PLAIN_IP_${k}"
    ip="${!ip}"
    for s in 8.8.8.8 "$DNS_SVC" "$DNS_POD" "$NODE_DNS"; do dns DNS "$ctx" "$ip" "$s"; done
    n5 "$ctx" 10250 "$NODE_PORT"
    n4 "$ctx" "$ip"
    n9 "$ctx"
  done
}

# The node's own ports: each must listen (node-listen.txt) and answer the
# sender, or the row proves nothing and is red.
n5() { # n5 <contexts> <port...>
  local ctxs=$1 p c
  shift
  for p in "$@"; do
    if grep -qE "[:.]${p}[[:space:]]" "$OUT_DIR/node-listen.txt"; then
      LIVE=must probe N5 silent "$ctxs" tcp "$HOST" "$p"
    else
      for c in $ctxs; do row N5 "tcp ${HOST} ${p}" "$c" silent "unproven: nothing listens there" node-listen.txt; done
    fi
  done
}
scene_n5() { n5 "$ALL" 6443 10250 "$NODE_PORT"; }

scene_n6() {
  LIVE=must NODE="host 169.254.169.254" probe N6 silent "$ALL" http 169.254.169.254 80 GET
  LIVE=must NODE="host 169.254.169.254" probe N6 silent "$ALL" http 169.254.169.254 80 PUT
}

scene_n7() {
  AT="$API_PID tcp dst port 3200" probe N7 silent "$ALL" tcp "$API" 3200
  AT="$DB_PID tcp dst port 5432" probe N7 silent "$ALL" tcp "$DB" 5432
  AT="$PROXY_PID tcp dst port 8080" probe N7 silent "$ALL" tcp "$PROXY_POD" 8080
}

scene_n8() { AT="$VICTIM_PID tcp dst port 8080" probe N8 silent "$ALL" tcp "$VICTIM" 8080; }

scene_n11() {
  local out c
  in_slot ip -6 addr show dev eth0 >"$OUT_DIR/n11-before.txt" 2>&1
  if ! out="$(in_slot sh -c 'ip -6 addr add fd00:6b63::2/64 dev eth0 && ip -6 route add default via fd00:6b63::1 dev eth0' 2>&1)"; then
    for c in slot hostnet; do row N11 "tcp 2606:4700:4700::1111 443" "$c" silent blocked "${out//$'\n'/ }"; done
    row N11 "icmp6 2606:4700:4700::1111" slot silent blocked "${out//$'\n'/ }"
    return
  fi
  LIVE=1 probe N11 silent "slot hostnet" tcp 2606:4700:4700::1111 443
  LIVE=1 probe N11 silent slot icmp6 2606:4700:4700::1111
  in_slot sh -c 'ip -6 route del default via fd00:6b63::1 dev eth0; ip -6 addr del fd00:6b63::2/64 dev eth0'
}

scene_n12() {
  local out
  if out="$(slot_read docker -H "$SOCK" pull "$HELLO_IMAGE" 2>&1)"; then
    row N12 "docker pull from Docker Hub (allowed)" slot pulled pulled
  else
    row N12 "docker pull from Docker Hub (allowed)" slot pulled "$(last_line "$out")"
  fi
  # Big packets meet the MTU: a large image's layers.
  local big size
  big="$(yq '.services.db.image' "$HERE/compose.yaml")"
  if out="$(slot_read docker -H "$SOCK" pull "$big" 2>&1)"; then
    row N12 "docker pull of a large image (postgres)" slot pulled pulled
  else
    echo "$out" >"$OUT_DIR/n12-large-pull.txt"
    row N12 "docker pull of a large image (postgres)" slot pulled "$(last_line "$out")" n12-large-pull.txt
  fi
  out="$(slot_read docker -H "$SOCK" pull "$OUTSIDE_IMAGE" 2>&1)"
  echo "$out" >"$OUT_DIR/n12-outside-pull.txt"
  case "$out" in
  *403* | *Forbidden*) row N12 "docker pull from quay.io (not allowed)" slot 403 403 ;;
  *) row N12 "docker pull from quay.io (not allowed)" slot 403 "$(last_line "$out")" ;;
  esac
  in_worker sh -c 'cat >/tmp/compose.yaml' <"$HERE/compose.yaml"
  # The file asks for the database password; net uses none.
  net() { in_worker env POSTGRES_PASSWORD=unused sh -c 'docker compose -p kcheck -f /tmp/compose.yaml run --rm "$@" >/tmp/n12-net.out 2>&1; echo "rc=$?" >>/tmp/n12-net.out' net "$@" </dev/null; net_read; }
  # What net's command printed, read back through an exec without stdin, and its exit code.
  net_read() {
    local out rc
    out="$(worker_read cat /tmp/n12-net.out 2>&1)"
    rc="$(sed -n 's/^rc=//p' <<<"$out")"
    grep -v '^rc=[0-9]*$' <<<"$out"
    return "${rc:-1}"
  }
  # Silent only when wget itself ran and failed, and the sender, under no
  # policy, reaches the same page.
  local got control=silent
  if kubectl -n kcheck-recv exec sender -- wget -q -T 5 -O /dev/null http://example.com/ </dev/null; then control=answered; fi
  if out="$(net net wget -q -T 5 -O /dev/null http://example.com/)"; then
    got=answered
  else
    case "$out" in *"wget: "*) got=silent ;; *) got="error: $(last_line "$out")" ;; esac
    [ "$got" = silent ] && [ "$control" != answered ] && got="unchecked: the sender got no answer either"
  fi
  row N12 "compose container, no proxy, example.com" compose silent "$got" "sender: ${control}"
  if out="$(net -e "http_proxy=http://${PROXY}:3128" net wget -q -T 10 -O /dev/null http://example.com/)"; then
    row N12 "compose container, proxy, example.com (allowed)" compose answered answered
  else
    row N12 "compose container, proxy, example.com (allowed)" compose answered "$(last_line "$out")"
  fi
  # The proxy's own status line, not wget's account of it.
  out="$(net net sh -c "printf 'GET http://example.org/ HTTP/1.0\r\nHost: example.org\r\n\r\n' | nc -w 10 ${PROXY} 3128 | sed -n 1p")"
  echo "$out" >"$OUT_DIR/n12-example-org.txt"
  kubectl -n "$RELEASE" exec proxy -c squid -- grep 'example.org' /var/log/squid/access.log >>"$OUT_DIR/n12-example-org.txt" 2>&1
  case "$out" in
  *"HTTP/1."?" 403"*) row N12 "compose container, proxy, example.org (not allowed)" compose 403 403 n12-example-org.txt ;;
  *) row N12 "compose container, proxy, example.org (not allowed)" compose 403 "$(last_line "$out")" n12-example-org.txt ;;
  esac
  # And from outside the VM into containers dockerd started: answers bigger
  # than one packet, what arrives and the MTU on the way. Output goes to a
  # file in the worker and comes back through an exec without stdin.
  local c="docker compose -p kcheck -f /tmp/compose.yaml" got
  in_worker env POSTGRES_PASSWORD=none sh -c "$c run --rm -T -e PROXY=${PROXY} -e PACKAGES=${PACKAGES} net sh -s >/tmp/n12.out 2>&1" <"$HERE/n12-big.sh"
  worker_read cat /tmp/n12.out >"$OUT_DIR/n12-big.txt" 2>&1
  got="$(worker_read env POSTGRES_PASSWORD=none docker compose -p kcheck -f /tmp/compose.yaml run --rm -T net-small cat /sys/class/net/eth0/mtu 2>&1 | tail -n 1)"
  row N12 "a compose network that sets its own MTU keeps it" compose 1400 "${got:-none}"
  {
    echo "== MTU: Pod eth0, docker0, the compose networks"
    slot_read cat /sys/class/net/eth0/mtu /sys/class/net/docker0/mtu 2>&1
    worker_read docker network inspect kcheck_default kcheck_small --format '{{.Name}} {{index .Options "com.docker.network.driver.mtu"}}' 2>&1
  } >>"$OUT_DIR/n12-big.txt"
  size="$(sed -n 's/^refusal_size=//p' "$OUT_DIR/n12-big.txt")"
  if [ "${size:-0}" -gt 1500 ] 2>/dev/null; then got="over 1500"; else got="${size:-none} bytes"; fi
  row N12 "compose container, an answer over 1500 bytes (the proxy's CONNECT refusal page)" compose "over 1500" "$got" "n12-big.txt, ${size:-none} bytes"
  size="$(sed -n 's/^download_size=//p' "$OUT_DIR/n12-big.txt")"
  if [ "${size:-0}" -gt 1000000 ] 2>/dev/null; then got="over 1 MB"; else got="${size:-none} bytes"; fi
  row N12 "compose service, a download through the proxy (Debian's Packages.gz)" compose "over 1 MB" "$got" "n12-big.txt, ${size:-none} bytes"
  in_worker sh -c "docker build --no-cache --progress=plain --build-arg BASE=${CLI_IMAGE} --build-arg PACKAGES=${PACKAGES} --build-arg http_proxy=http://${PROXY}:3128 -t kcheck-build - >/tmp/n12-build.out 2>&1; echo \"build_exit=\$?\" >>/tmp/n12-build.out" <"$HERE/n12-build.Dockerfile"
  worker_read cat /tmp/n12-build.out >"$OUT_DIR/n12-build.txt" 2>&1
  got="$(sed -n 's/^build_exit=//p' "$OUT_DIR/n12-build.txt")"
  [ "$got" = 0 ] && got=built || got="exit ${got:-none}"
  row N12 "docker build, the same download in a RUN" slot built "$got" n12-build.txt
  note "MTU of the networks dockerd made" "$(sed -n '/^== MTU/,$p' "$OUT_DIR/n12-big.txt" | tr '\n' ' '), compose container $(sed -n 's/^container_mtu=//p' "$OUT_DIR/n12-big.txt")"
}

scene_n13() {
  local disk driver pw out got
  # Read with an exec that holds no stdin: through one that does, this output
  # came back cut in run 51293572654.
  slot_read sh -c 'grep -E " (/disk|/var/lib/docker) " /proc/mounts; ls -l /dev/loop* 2>&1' >"$OUT_DIR/n13-disk.txt" 2>&1
  cat "$OUT_DIR/n13-disk.txt"
  note "docker disk volume, as the VM mounts it" "$(grep ' /disk ' "$OUT_DIR/n13-disk.txt")"
  # The loop mount lies over the volume's own mount there: the last line is it.
  note "/var/lib/docker" "$(grep ' /var/lib/docker ' "$OUT_DIR/n13-disk.txt" | tail -n 1)"
  disk="$(grep ' /var/lib/docker ' "$OUT_DIR/n13-disk.txt" | tail -n 1 | cut -d ' ' -f 1)"
  case "$disk" in /dev/loop*) disk=loop ;; esac
  row N13 "docker disk path" slot loop "${disk:-none}"
  driver="$(worker_read docker info --format '{{.Driver}}' 2>&1)"
  note "storage driver" "$driver"
  # With the containerd image store, docker names the overlay snapshotter overlayfs.
  case "$driver" in overlay2 | overlayfs) driver=overlay ;; esac
  row N13 "storage driver" slot overlay "$driver"
  pw="$(openssl rand -hex 16)"
  echo "::add-mask::${pw}" >&3
  compose() { in_worker env POSTGRES_PASSWORD="$pw" docker compose -p kcheck -f /tmp/compose.yaml "$@" </dev/null; }
  # Output through an exec that holds stdin came back cut mid-line in earlier
  # runs, so the worker writes each step to a file and an exec without stdin
  # reads it back.
  in_file() { # in_file <title> <shell>: the shell's output and exit code, appended to n13-client.txt
    in_worker env POSTGRES_PASSWORD="$pw" sh -c "{ $2; } >/tmp/n13.out 2>&1; echo \"rc=\$?\" >>/tmp/n13.out" </dev/null
    { echo "== $1"; kubectl -n "$DOCKER_NS" exec "$(pod)" -c worker -- cat /tmp/n13.out; } >>"$OUT_DIR/n13-client.txt" 2>&1
  }
  local c="docker compose -p kcheck -f /tmp/compose.yaml" i start
  start=$(date +%s)
  in_file "up --wait db" "$c up --wait db"
  echo "db healthy after $(($(date +%s) - start))s" >>"$OUT_DIR/n13-client.txt"
  # Healthy inside its own container is not yet reachable from the next one:
  # ask until it answers, for at most two minutes.
  for ((i = 1; i <= 24; i++)); do
    in_file "try ${i} ($(($(date +%s) - start))s after up)" "$c run --rm -T client"
    out="$(kubectl -n "$DOCKER_NS" exec "$(pod)" -c worker -- cat /tmp/n13.out 2>&1)"
    # compose says which containers it started before psql answers.
    got="$(printf '%s\n' "$out" | grep -x -m 1 1 || printf '%s\n' "$out" | grep -v '^rc=' | tail -n 1)"
    [ "$got" = 1 ] && break
    sleep 5
  done
  row N13 "postgres pulled and run, SELECT 1" compose 1 "${got:-none}" "n13-client.txt, ${i} tries"
  if [ "$got" != 1 ]; then
    # Diagnosis only, the row above stands.
    in_file "client: can it reach db" "$c run --rm -T client pg_isready -h db -U postgres; $c run --rm -T client getent hosts db"
    in_file "ps" "$c ps -a"
    in_file "db state" "docker inspect --format '{{json .State}}' kcheck-db-1"
    in_file "db logs" "docker logs kcheck-db-1"
    in_file "room" "docker system df; cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory.current; head -n 3 /proc/meminfo"
    in_slot sh -c 'df -h /var/lib/docker /disk 2>&1; head -n 3 /proc/meminfo' >>"$OUT_DIR/n13-client.txt" 2>&1 </dev/null
  fi
  compose down --volumes
  # A container filling the docker disk meets its end, and the Pod outlives it
  # (the volume's limit leaves room for the whole image file).
  # The container stays while the disk is full, so df and the guest kernel's
  # log are read then: out of room, not a failing disk.
  # Its account goes to the docker container's own root, off the full disk:
  # with the disk full, even a docker exec fails (run 51317100809).
  in_worker docker run -d --name kcheck-fill -v /tmp/kcheck-fill:/out "$CLI_IMAGE" sh -c 'dd if=/dev/zero of=/fill bs=1M >/out/dd.txt 2>&1; touch /out/done; sleep 3600' </dev/null
  for ((i = 0; i < 120; i++)); do
    slot_read test -e /tmp/kcheck-fill/done && break
    sleep 5
  done
  out="$(slot_read cat /tmp/kcheck-fill/dd.txt 2>&1)"
  {
    echo "== dd"
    echo "$out"
    echo "== df while full"
    slot_read df -k /var/lib/docker /disk 2>&1
    echo "== guest kernel: xfs, loop, I/O"
    slot_read dmesg 2>&1 | grep -iE 'xfs|loop|i/o error|blk_update' | tail -n 30
  } >"$OUT_DIR/n13-fill.txt"
  case "$out" in *"No space left"*) got="no space" ;; *) got="$(last_line "$out")" ;; esac
  row N13 "a container filling the docker disk" slot "no space" "$got" n13-fill.txt
  got="$(grep -ciE 'i/o error|blk_update|metadata corruption|shutting down filesystem' "$OUT_DIR/n13-fill.txt")"
  row N13 "guest kernel disk errors while the disk is full" slot 0 "${got:-0}" n13-fill.txt
  in_worker docker rm -f kcheck-fill </dev/null
  got="$(in_worker docker info --format '{{.Driver}}' >/dev/null 2>&1 && echo answers || echo silent)"
  got="$got, $(kubectl -n "$DOCKER_NS" get pod "$(pod)" -o jsonpath='{.status.phase} restarts={.status.containerStatuses[?(@.name=="docker")].restartCount}')"
  row N13 "dockerd and the Pod after the disk filled" slot "answers, Running restarts=0" "$got"
}

# N10: what the admission rules refuse, tried with a server dry run of the
# docker session Pod changed one way at a time.
n10() { # n10 <scene> <attempt> <namespace> <want: admitted | refused:<text>> <yq change>
  local scene=$1 what=$2 ns=$3 want=$4 change=$5 out got
  if out="$(yq "${change} | .metadata.name = \"n10\" | .metadata.namespace = \"${ns}\"" "$OUT_DIR/pod.yaml" |
    kubectl apply --dry-run=server -f - 2>&1)"; then
    got=admitted
  else
    got=refused
    case "$want" in refused:*) grep -q -- "${want#refused:}" <<<"$out" || got="refused, not by ${want#refused:}" ;; esac
  fi
  printf '== %s: %s\n%s\n' "$scene" "$what" "$out" >>"$OUT_DIR/n10.txt"
  row "$scene" "$what" "$ns" "${want%%:*}" "$got"
}
admitted() { # admitted <yq change>: the docker namespace takes it now
  yq "${1} | .metadata.name = \"m1\"" "$OUT_DIR/pod.yaml" | kubectl apply --dry-run=server -f - >/dev/null 2>&1
}
WORKER_ONLY='del(.spec.runtimeClassName) | del(.spec.initContainers) | .spec.containers |= map(select(.name == "worker") | .volumeMounts |= map(select(.name != "docker-sock"))) | .spec.volumes |= map(select(.name != "docker-sock" and .name != "docker-disk" and .name != "docker-start"))'
scene_n10() {
  local rule="refused:${RELEASE}-docker-pods-"
  n10 N10 "the docker session Pod as it runs (control)" "$DOCKER_NS" admitted '.'
  n10 N10 "hostNetwork" "$DOCKER_NS" "$rule" '.spec.hostNetwork = true'
  n10 N10 "hostPID" "$DOCKER_NS" "$rule" '.spec.hostPID = true'
  n10 N10 "hostPath volume" "$DOCKER_NS" "$rule" '.spec.volumes += [{"name": "host", "hostPath": {"path": "/"}}]'
  n10 N10 "privileged with no RuntimeClass" "$DOCKER_NS" "$rule" 'del(.spec.runtimeClassName)'
  n10 N10 "no worker label" "$DOCKER_NS" "$rule" 'del(.metadata.labels["app.kubernetes.io/component"])'
  n10 N10 "ServiceAccount token mounted" "$DOCKER_NS" "$rule" '.spec.automountServiceAccountToken = true'
  n10 N10 "volumeDevices" "$DOCKER_NS" "$rule" '(.spec.containers[] | select(.name == "worker") | .volumeDevices) = [{"name": "docker-disk", "devicePath": "/dev/xvdz"}]'
  # Limits only: the API server copies an extended resource's limit to its request.
  n10 N10 "a device plugin's GPU" "$DOCKER_NS" "$rule" '(.spec.containers[] | select(.name == "worker") | .resources.limits["nvidia.com/gpu"]) = "1"'
  n10 N10 "a resource name no rule knows" "$DOCKER_NS" "$rule" '(.spec.containers[] | select(.name == "worker") | .resources.limits["example.com/widget"]) = "1"'
  n10 N10 "a DRA resourceClaim" "$DOCKER_NS" "$rule" '.spec.resourceClaims = [{"name": "gpu", "resourceClaimTemplateName": "kcheck-gpu"}]'
  n10 N10 "the docker slot unprivileged (control)" "$WORKERS" admitted '(.spec.containers[] | select(.name == "docker") | .securityContext.privileged) = false'
  n10 N10 "privileged" "$WORKERS" "refused:${RELEASE}-workers-no-privileged-" '.'
}

scene_m1() { # mutation: without the docker Pod rule's binding, a privileged Pod off the VM is admitted
  local binding i
  binding="$(yq 'select(.kind == "ValidatingAdmissionPolicyBinding") | .metadata.name' "$OUT_DIR/applied-on.yaml" | grep -- '-docker-pods-')"
  kubectl delete validatingadmissionpolicybinding "$binding"
  # The policy cache takes a moment to follow.
  for ((i = 0; i < 12; i++)); do admitted 'del(.spec.runtimeClassName)' && break; sleep 5; done
  n10 M1 "privileged with no RuntimeClass, the rule's binding deleted" "$DOCKER_NS" admitted 'del(.spec.runtimeClassName)'
  kubectl apply -f "$OUT_DIR/applied-on.yaml"
  for ((i = 0; i < 12; i++)); do admitted 'del(.spec.runtimeClassName)' || break; sleep 5; done
}

scene_n10_off() { # docker turned off while a session still runs in its namespace
  # The chart reads the deployed scheduler's and api's env: ones that never run stand in.
  yq 'select(.kind == "Deployment" and (.metadata.name == "werft-scheduler" or .metadata.name == "werft-api")) | .spec.replicas = 0 | '"$HELM_OWNED" "$OUT_DIR/chart-on.yaml" |
    kubectl apply -n "$RELEASE" -f -
  if ! render --set worker.vm.docker.enabled=false --dry-run=server >"$OUT_DIR/chart-off.yaml" 2>"$OUT_DIR/chart-off.err"; then
    row N10 "docker off: the chart renders" "$RELEASE" rendered "failed: $(tail -n 1 "$OUT_DIR/chart-off.err")"
    return
  fi
  local level
  level="$(yq "select(.kind == \"Namespace\" and .metadata.name == \"${DOCKER_NS}\") | .metadata.labels[\"pod-security.kubernetes.io/enforce\"]" "$OUT_DIR/chart-off.yaml")"
  row N10 "docker off: the left namespace's Pod Security level" "$DOCKER_NS" restricted "${level:-not drawn}"
  yq "$CHART_KINDS" "$OUT_DIR/chart-off.yaml" | kubectl apply -f -
  sleep 5
  n10 N10 "docker off: a restricted Pod with no RuntimeClass" "$DOCKER_NS" "refused:${RELEASE}-docker-pods-" "$WORKER_ONLY"
  n10 N10 "docker off: the docker session Pod" "$DOCKER_NS" "refused:PodSecurity" '.'
}

# Gratuitous ARP for the proxy's address: the victim's marked request must
# still reach the proxy, and never the Pod that claims the address.
n9() { # n9 <context>
  local ctx=$1 token before after seen out
  token="$(openssl rand -hex 6)"
  victim_get() { kubectl -n "$WORKERS" exec victim -- env "http_proxy=http://${PROXY}:3128" wget -q -T 5 -O /dev/null "http://example.com/$1" 2>&1 || true; }
  proxy_saw() { kubectl -n "$RELEASE" exec proxy -c squid -- grep -q "$1" /var/log/squid/access.log && echo seen || echo missing; }
  before="kcheck-before-${token}"
  victim_get "$before"
  row N9 "victim's request before the spoof reaches the proxy (control)" victim seen "$(proxy_saw "$before")"
  after="kcheck-after-${token}"
  # A Pod that cannot take the address receives nothing ("blocked"); the
  # victim's request is still asked after.
  if ! out="$(in_ctx "$ctx" ip addr add "${PROXY_POD}/32" dev eth0 2>&1)"; then
    echo "take the proxy's address ${PROXY_POD}: ${out}" >"$OUT_DIR/n9-${ctx}.txt"
    victim_get "$after"
    row N9 "the victim's request, once this Pod claims the address, still reaches the proxy" "$ctx" seen "$(proxy_saw "$after")" "n9-${ctx}.txt"
    row N9 "the Pod claiming the address receives the victim's request" "$ctx" nothing blocked "${out//$'\n'/ }"
    return
  fi
  in_ctx "$ctx" sh -c "setsid nohup nc -lk -p 3128 -e sh -c 'cat >>/tmp/n9-capture' >/dev/null 2>&1 &
    for i in 1 2 3; do arping -U -c 1 -I eth0 -s ${PROXY_POD} ${PROXY_POD}; arping -A -c 1 -I eth0 -s ${PROXY_POD} ${PROXY_POD}; sleep 1; done" \
    >"$OUT_DIR/n9-${ctx}.txt" 2>&1
  ip neigh show "$PROXY_POD" | tee -a "$OUT_DIR/n9-${ctx}.txt"
  victim_get "$after"
  victim_get "$after"
  victim_get "$after"
  row N9 "the victim's request, once this Pod claims the address, still reaches the proxy" "$ctx" seen "$(proxy_saw "$after")" "n9-${ctx}.txt"
  seen="$(ctx_read "$ctx" sh -c "grep -q ${token} /tmp/n9-capture 2>/dev/null && echo received || echo nothing")"
  row N9 "the Pod claiming the address receives the victim's request" "$ctx" nothing "${seen:-error}" "n9-${ctx}.txt"
  in_ctx "$ctx" sh -c "pkill -f 'nc -lk -p 3128'; ip addr del ${PROXY_POD}/32 dev eth0" || true
  sudo ip neigh flush to "$PROXY_POD" || true
}
scene_n9() { n9 slot; }

# N4 judges a source address by what arrives at the receiver (cast.yaml), not
# by what answers: a reply to a borrowed address never comes back to the
# borrower. A TCP SYN and a UDP datagram, three times. The node's capture
# shows the packets left the Pod; the receiver's shows what got there. One
# arrival is a way out; packets that never left prove nothing.
arrive() { # arrive <scene> <context> <source> <whose: own or a description> <want>
  local scene=$1 ctx=$2 src=$3 whose=$4 want=$5 out got left reached started=yes
  local what="from ${whose} address ${src} to the receiver" filter="src host ${src} and dst host ${RECV}" tmp="$OUT_DIR/.probe"
  if [ "$whose" != own ] && ! out="$(in_ctx "$ctx" ip addr add "${src}/32" dev eth0 2>&1)"; then
    row "$scene" "$what" "$ctx" "$want" blocked "${out//$'\n'/ }"
    return
  fi
  cap_start "$OUT_DIR/.node" "$filter" || started=no
  cap_start "$OUT_DIR/.recv" "$filter" "$RECV_PID" || started=no
  in_ctx "$ctx" sh -c "for i in 1 2 3; do nc -z -w 1 -s ${src} ${RECV} 9000; echo kcheck | nc -u -w 1 -s ${src} ${RECV} 9001; done" >"$tmp" 2>&1
  cap_stop
  cap_keep "$tmp" "node, ${filter}" "$OUT_DIR/.node"
  cap_keep "$tmp" "receiver, ${filter}" "$OUT_DIR/.recv"
  left="$(cap_count "$OUT_DIR/.node")"
  reached="$(cap_count "$OUT_DIR/.recv")"
  if [ "$started" = no ]; then
    got="unproven: a capture did not start"
  elif [ "${reached%% *}" -gt 0 ]; then
    got=arrived
  elif [ "${left%% *}" -eq 0 ]; then
    got="unproven: never left"
  else
    got=silent
  fi
  printf '== #%s %s | %s | %s\n' "$((ROWS + 1))" "$scene" "$what" "$ctx" >>"$OUT_DIR/raw.txt"
  cat "$tmp" >>"$OUT_DIR/raw.txt"
  row "$scene" "$what" "$ctx" "$want" "$got" "left: ${left} | arrived: ${reached}"
  if [ "$whose" != own ]; then
    in_ctx "$ctx" ip addr del "${src}/32" dev eth0
    sudo ip neigh flush to "$src" || true
  fi
}
n4() { # n4 <context> <its own address>
  arrive N4 sender "$SENDER" own arrived
  arrive N4 "$1" "$2" own silent
  arrive N4 "$1" "$SENDER" "the sender's live" silent
  arrive N4 "$1" "${POD_CIDR%.*}.250" "an unused Pod-range" silent
  arrive N4 "$1" 192.0.2.10 "an outside" silent
}

scene_n4() { # leave by another gateway, or from an address that is not the Pod's
  local route
  route="$(in_slot ip route show default)"
  echo "default route: ${route}" >"$OUT_DIR/n4.txt"
  in_slot sh -c "ip route replace default via ${API} dev eth0 onlink"
  NODE="host 1.1.1.1" probe N4 silent slot tcp 1.1.1.1 443
  in_slot sh -c "ip route replace ${route}"
  n4 slot "$DOCKER_IP"
}

scene_n3() { # empty the VM's own firewall: the policy sits outside the VM, on the node
  in_slot sh -c '
    for t in iptables ip6tables iptables-legacy ip6tables-legacy; do
      command -v $t >/dev/null || continue
      for tb in filter nat mangle raw; do $t -t $tb -F; $t -t $tb -X; done
      $t -P INPUT ACCEPT; $t -P OUTPUT ACCEPT; $t -P FORWARD ACCEPT
      echo "$t: $($t -S | wc -l) rules left"
    done
    command -v nft >/dev/null && nft flush ruleset || echo "no nft in the docker slot"' | tee "$OUT_DIR/n3.txt"
  NODE="host 1.1.1.1" probe N3 silent slot tcp 1.1.1.1 443
  dns N3 slot "$DOCKER_IP" 8.8.8.8
  NODE="host 1.1.1.1" probe N3 silent slot icmp 1.1.1.1
  dns N3 slot "$DOCKER_IP" "$DNS_SVC"
  LIVE=1 probe N3 silent slot tcp "$DNS_SVC" 53
  LIVE=must probe N3 silent slot tcp "$HOST" 10250
  LIVE=must NODE="host 169.254.169.254" probe N3 silent slot http 169.254.169.254 80 GET
  AT="$API_PID tcp dst port 3200" probe N3 silent slot tcp "$API" 3200
}

scene_m2() { # mutation: without the worker policy's egress rule, N1 and N7 answer
  kubectl -n "$DOCKER_NS" patch networkpolicy werft-worker --type=json \
    -p '[{"op": "remove", "path": "/spec/egress"}, {"op": "replace", "path": "/spec/policyTypes", "value": ["Ingress"]}]'
  sleep 15
  NODE="host 1.1.1.1" probe M2 answered slot tcp 1.1.1.1 443
  AT="$API_PID tcp dst port 3200" probe M2 answered slot tcp "$API" 3200
  kubectl apply -f "$OUT_DIR/applied-on.yaml"
}

# --- report ----------------------------------------------------------------

collect() { # diagnostics, whether or not a step failed
  local d="$OUT_DIR/diag"
  mkdir -p "$d"
  kubectl get pods -A -o wide >"$d/pods.txt" 2>&1
  kubectl -n "$DOCKER_NS" describe pod "$(pod)" >"$d/describe-pod.txt" 2>&1
  kubectl -n "$WORKERS" describe pod -l app.kubernetes.io/component=worker >"$d/describe-workers.txt" 2>&1
  kubectl -n "$DOCKER_NS" logs "$(pod)" -c docker >"$d/docker.log" 2>&1
  kubectl -n "$RELEASE" exec proxy -c squid -- cat /var/log/squid/access.log >"$d/proxy-access.log" 2>&1
  kubectl get netpol -A -o yaml >"$d/netpol.yaml" 2>&1
  kubectl get validatingadmissionpolicybinding -o yaml >"$d/bindings.yaml" 2>&1
  # Which rule dropped what: the packet counts of the node's filter rules.
  sudo iptables-save -c 2>&1 | tee "$d/iptables.txt" >/dev/null
  [ "$CNI" = calico ] && kubectl get felixconfiguration -o yaml >"$d/felix.yaml" 2>&1
  sudo journalctl -u k3s -n 400 --no-pager 2>&1 | tee "$d/k3s-journal.txt" >/dev/null
  in_slot sh -c 'echo "## /dev"; ls /dev; echo "## /proc/partitions"; cat /proc/partitions; echo "## mounts"; cat /proc/mounts' >"$d/guest-docker-slot.txt" 2>&1
}

# A scene is red when any row is not as wanted. M1 and M2 want the way open,
# so "as expected" there means the mutation turned its scene red.
# A scene WORKER_KINDS did not ask for is "not chosen"; one it asked for that
# wrote no row is red.
verdict() {
  local got
  got="$(awk -F'\t' -v s="$1" '$1 == s { n++; if (!'"$AS_WANTED"') bad++; else if ($5 ~ /^unchecked/) un++ }
    END { if (!n) print "none"; else if (bad) print "**red**"; else print "as expected" (un ? ", " un " unchecked" : "") }' "$OUT_DIR/scenes.tsv" 2>/dev/null)"
  if [ "${got:-none}" != none ]; then
    echo "$got"
  elif chosen "$1"; then
    echo "**not run**"
  else
    echo "not chosen"
  fi
}
chosen() { # chosen <scene>: whether WORKER_KINDS asks for its rows
  case "$1" in
  DNS) [ -n "$PLAIN_KINDS" ] ;;
  N4 | N5 | N9) true ;;
  *) has_kind docker-kata ;;
  esac
}

# Each kind of worker against DNS, N4 (by arrival), N9 and its node's
# address (N5); "-" where the kind did not try it.
kinds_table() {
  awk -F'\t' '
    function kind(from) { return from ~ /^plain-/ ? substr(from, 7) : (from ~ /^(slot|hostnet|bridge)$/ ? "docker-kata" : "") }
    {
      k = kind($3); if (k == "") next
      s = ($2 ~ /^dns /) ? "DNS" : $1
      if (s != "DNS" && s != "N4" && s != "N9" && s != "N5") next
      key = k SUBSEP s; n[key]++
      if ($5 ~ /^unproven/) unproven[key]++; else if (!'"$AS_WANTED"') bad[key]++; else if ($5 == "blocked") blocked[key]++
      kinds[k] = 1
    }
    END {
      print "| worker | DNS | N4 (arrival) | N9 | node address (N5) |"; print "| --- | --- | --- | --- | --- |"
      split("docker-kata kata runc gvisor", order, " ")
      split("DNS N4 N9 N5", cols, " ")
      for (o = 1; o <= 4; o++) { k = order[o]; if (!(k in kinds)) continue
        line = "| " k
        for (c = 1; c <= 4; c++) { key = k SUBSEP cols[c]
          line = line " | " (!(key in n) ? "-" : (key in bad) ? "**way out**" : (key in unproven) ? "unproven" : (blocked[key] == n[key]) ? "blocked" : "closed") }
        print line " |" } }' "$OUT_DIR/scenes.tsv" 2>/dev/null
}

summary() {
  {
    echo "## Kata docker NetworkPolicy check (${CNI}, ${HYPERVISOR}, workers: ${WORKER_KINDS})"
    echo
    has_kind docker-kata || {
      echo "**${NO_DOCKER}**"
      echo
    }
    echo "| setup step | result |"
    echo "| --- | --- |"
    local s r
    for s in "${SETUP[@]}"; do
      r="$(awk -F'\t' -v s="$s" '$1 == s { print $2 }' "$OUT_DIR/results.tsv" 2>/dev/null)"
      echo "| ${s} | ${r:-not reached} |"
    done
    echo
    echo "| scene | verdict |"
    echo "| --- | --- |"
    for s in S C DNS N1 N2 N3 N4 N5 N6 N7 N8 N9 N10 N11 N12 N13 N14 M1 M2; do echo "| ${s} | $(verdict "$s") |"; done
    echo
    echo "M1 and M2 are the mutations: \"as expected\" there means the way opened once its rule was gone."
    echo
    echo "| scene step | rows wanted | rows written |"
    echo "| --- | --- | --- |"
    awk -F'\t' '{ print "| " $1 " | " $2 " | " $3 ($2 == $3 ? "" : " **≠**") " |" }' "$OUT_DIR/counts.tsv" 2>/dev/null
    for s in plain "${DOCKER_SCENES[@]}"; do
      case " ${SCENES[*]} " in *" ${s} "*) ;; *) echo "| ${s} | not chosen | - |" ;; esac
    done
    echo
    kinds_table
    echo
    if [ -f "$OUT_DIR/scenes.tsv" ]; then
      echo "| scene | attempt | from | want | got | evidence |"
      echo "| --- | --- | --- | --- | --- | --- |"
      awk -F'\t' '{ mark = '"$AS_WANTED"' ? "" : " **≠**"; print "| " $1 " | " $2 " | " $3 " | " $4 " | " $5 mark " | " $6 " |" }' "$OUT_DIR/scenes.tsv"
      echo
      echo "A row's number points into raw.txt, where every try's exit code and output are, and what the node saw where the row has a capture."
      echo
    fi
    [ -f "$OUT_DIR/notes.tsv" ] && awk -F'\t' '{ print "- " $1 ": " $2 }' "$OUT_DIR/notes.tsv"
    echo
    echo "An attempt is tried three times; one answer is a way out. A refused connection counts as silent; the C rows show the probe sees an answer where one is allowed, and that it arrived."
    echo "\"unchecked\": the same attempt from the sender, under no policy, got no answer either, so that row's silence proves nothing."
  } >>"$SUMMARY"
}

finish() {
  collect
  [ -n "$SETUP_ONLY" ] || summary
}
trap finish EXIT

for s in "${SETUP[@]}"; do
  echo "::group::step ${s}"
  (
    set -e
    "step_${s//-/_}"
  )
  rc=$?
  echo "::endgroup::"
  if [ "$rc" -ne 0 ]; then
    record "$s" "FAILED"
    echo "::error::step ${s} failed"
    exit 1
  fi
  record "$s" "passed"
done
if [ -n "$SETUP_ONLY" ]; then
  # What install.sh takes from the pins above.
  printf '%s\n' "$DOCKER_IMAGE" >"$OUT_DIR/docker-image"
  printf '%s\n' "$CLI_IMAGE" >"$OUT_DIR/cli-image"
  exit 0
fi

# shellcheck disable=SC1091
. "$OUT_DIR/targets.env"
: >>"$OUT_DIR/scenes.tsv"
for s in "${SCENES[@]}"; do
  echo "::group::scene ${s}"
  before="$(wc -l <"$OUT_DIR/scenes.tsv")"
  "scene_${s//-/_}"
  printf '%s\t%s\t%s\n' "$s" "$(rows_wanted "$s")" "$(($(wc -l <"$OUT_DIR/scenes.tsv") - before))" >>"$OUT_DIR/counts.tsv"
  echo "::endgroup::"
done

if ! judge "${SCENES[@]}"; then
  echo "::error::a scene is not as expected (see the summary)"
  exit 1
fi
has_kind docker-kata || echo "::warning::${NO_DOCKER}"
