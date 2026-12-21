#!/usr/bin/env bash
# Answers one question on a GitHub-hosted ubuntu-24.04 runner: does rootless
# Docker come up as a sidecar in a Kata microVM Pod without `privileged`, run
# hello-world and a small compose, and with which securityContext.
#
#   HYPERVISOR=qemu|clh OUT_DIR=<dir> deploy/kata-check/run.sh
#
# Steps run in order and the first failure ends the run with its name, because
# the step that stopped is half of the result. Each step's output and the
# diagnostics land in OUT_DIR; the result table goes to $GITHUB_STEP_SUMMARY.
# Needs sudo, curl, jq, openssl and systemd (the runner has them).
set -uo pipefail

HYPERVISOR="${HYPERVISOR:?HYPERVISOR must be qemu or clh}"
case "$HYPERVISOR" in qemu | clh) ;; *)
  echo "HYPERVISOR must be qemu or clh, not '${HYPERVISOR}'" >&2
  exit 1
  ;;
esac
OUT_DIR="${OUT_DIR:?OUT_DIR is required}"
HERE="$(cd "$(dirname "$0")" && pwd)"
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
CLI_IMAGE="docker:29.10.2-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439"
HELLO_IMAGE="hello-world@sha256:8c1bdbe92e92a6c632bd8ece95b3547a40c7607df1e44fd91f649a030a4abdd1"
POD=kata-docker-check
STEPS=(kvm k3s kata kata-pod image netinfo dockerd hello-world compose limits memory)
SETUID_IMAGE="docker.io/kata-check/dind-rootless-setuid:local"

export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
kubectl() { k3s kubectl "$@"; }
in_worker() { kubectl exec "$POD" -c worker -- "$@"; }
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

mem_snapshot() { # mem_snapshot <label>: guest and host sides of the VM
  {
    echo "## $1"
    in_worker sh -c 'grep -E "^(MemTotal|MemAvailable):" /proc/meminfo' || true
    ps -eo rss,comm | awk '/qemu|cloud-hyp/'
  } >>"$OUT_DIR/memory.txt"
}

step_kvm() {
  ls -l /dev/kvm
  grep -m1 -o -E 'vmx|svm' /proc/cpuinfo | tee "$OUT_DIR/cpu-virt.txt"
  lscpu | grep -E 'Model name|Virtualization' | tee -a "$OUT_DIR/cpu-virt.txt"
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
  sudo systemd-run --unit=k3s --property=Restart=no /usr/local/bin/k3s server \
    --disable=traefik --disable=servicelb --disable=metrics-server \
    --write-kubeconfig-mode=644
  retry 30 kubectl wait --for=condition=Ready node --all --timeout=20s
  kubectl get node -o wide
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
  note "pod MTU" "$mtu"
  [ "$guest" != "$host" ]
  kubectl delete pod kata-uname --wait=false
}

step_image() { # built on the runner and imported into the node; never pushed
  docker build -t "$SETUID_IMAGE" -f "$HERE/Dockerfile.docker-setuid" "$HERE"
  docker run --rm --entrypoint sh "$SETUID_IMAGE" -c 'id; ls -ln /usr/bin/newuidmap /usr/bin/newgidmap' |
    tee "$OUT_DIR/setuid-image.txt"
  docker save "$SETUID_IMAGE" | sudo k3s ctr -n k8s.io images import -
  sudo k3s ctr -n k8s.io images ls -q | grep -F "$SETUID_IMAGE"
}

seccomp_pod() { # seccomp_pod <name> <seccompProfile type or "">
  local sc="{}"
  [ -n "$2" ] && sc="{\"seccompProfile\": {\"type\": \"$2\"}}"
  kubectl apply -f - <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: $1
spec:
  runtimeClassName: kata-${HYPERVISOR}
  automountServiceAccountToken: false
  restartPolicy: Never
  containers:
    - name: probe
      image: ${CLI_IMAGE}
      command: ["sh", "-c", "grep -E '^(Seccomp|NoNewPrivs)' /proc/self/status"]
      securityContext: ${sc}
EOF
  kubectl wait pod/"$1" --for=jsonpath='{.status.phase}'=Succeeded --timeout=300s
  echo "== $1 (seccompProfile: ${2:-unset})"
  kubectl logs "$1"
}

step_guest_seccomp() { # 94S-3530: does disable_guest_seccomp=false bring seccomp into the guest
  {
    echo "## config files naming disable_guest_seccomp"
    sudo grep -rn --include='*.toml' disable_guest_seccomp /opt/kata 2>&1
    echo "## containerd runtime entries for kata-${HYPERVISOR}"
    sudo grep -rn -A6 "kata-${HYPERVISOR}" /var/lib/rancher/k3s/agent/etc/containerd/ 2>&1 | grep -iE 'kata|config|runtime_type' | head -20
    echo "## before (Kata default)"
    seccomp_pod sc-before-default RuntimeDefault
    seccomp_pod sc-before-unset ""
    sudo grep -rl --include='*.toml' -E '^\s*disable_guest_seccomp\s*=' /opt/kata |
      xargs -r sudo sed -i -E 's/^(\s*)disable_guest_seccomp\s*=.*/\1disable_guest_seccomp = false/'
    echo "## config after the change"
    sudo grep -rn --include='*.toml' -E '^\s*disable_guest_seccomp' /opt/kata
    echo "## after (disable_guest_seccomp = false)"
    seccomp_pod sc-after-default RuntimeDefault
    seccomp_pod sc-after-unset ""
  } 2>&1 | tee "$OUT_DIR/guest-seccomp.txt"
}

step_netinfo() { # which rootlesskit network drivers exist and whether /dev/net/tun is there
  kubectl apply -f - <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: netinfo
spec:
  runtimeClassName: kata-${HYPERVISOR}
  automountServiceAccountToken: false
  restartPolicy: Never
  containers:
    - name: probe
      image: ${SETUID_IMAGE}
      imagePullPolicy: Never
      command:
        - sh
        - -c
        - |
          echo "## rootlesskit"; rootlesskit --version
          rootlesskit --help 2>&1 | grep -A12 -E '^\s+--net\b'
          echo "## binaries"
          for b in slirp4netns pasta passt vpnkit lxc-user-nic gvisor-tap-vsock; do printf '%s: ' "\$b"; command -v "\$b" || echo missing; done
          echo "## /dev/net"; ls -l /dev/net 2>&1
          echo "## dockerd-rootless.sh net lines"; grep -n -E 'ROOTLESSKIT_NET|net=' "\$(command -v dockerd-rootless.sh)"
      securityContext: {"runAsNonRoot": true, "runAsUser": 1000, "allowPrivilegeEscalation": true, "capabilities": {"drop": ["ALL"], "add": ["SETUID", "SETGID"]}}
EOF
  kubectl wait pod/netinfo --for=jsonpath='{.status.phase}'=Succeeded --timeout=300s || true
  kubectl logs netinfo | tee "$OUT_DIR/netinfo.txt"
}

start_docker_pod() { # start_docker_pod <net driver>: 0 when docker info answers
  kubectl delete pod "$POD" --ignore-not-found --wait=true
  sed -e "s/__HYPERVISOR__/${HYPERVISOR}/" -e "s/__MTU__/$(cat "$OUT_DIR/mtu")/" -e "s/__NET__/$1/" \
    "$HERE/pod.yaml" | kubectl apply -f -
  kubectl wait pod/"$POD" --for=condition=Ready --timeout=300s || return 1
  local i
  for ((i = 0; i < 24; i++)); do
    if in_worker docker info >"$OUT_DIR/docker-info.txt" 2>&1; then
      return 0
    fi
    if [ "$(kubectl get pod "$POD" -o jsonpath='{.status.containerStatuses[?(@.name=="docker")].state.terminated.reason}')" != "" ]; then
      break
    fi
    sleep 5
  done
  return 1
}

step_dockerd() {
  local net ok=""
  for net in slirp4netns pasta gvisor-tap-vsock vpnkit lxc-user-nic; do
    echo "===== net=${net}"
    if start_docker_pod "$net"; then
      ok="$net"
      note "rootlesskit net" "$net"
      break
    fi
    kubectl logs "$POD" -c docker 2>&1 | tail -n 4 | tee -a "$OUT_DIR/net-attempts.txt"
    echo "net=${net} FAILED" | tee -a "$OUT_DIR/net-attempts.txt"
  done
  [ -n "$ok" ]
  cat "$OUT_DIR/docker-info.txt"
  local sec driver
  sec="$(in_worker docker info --format '{{.SecurityOptions}}')"
  driver="$(in_worker docker info --format '{{.Driver}}')"
  note "docker security options" "$sec"
  note "storage driver" "$driver"
  note "cgroup" "$(in_worker docker info --format '{{.CgroupDriver}} v{{.CgroupVersion}}')"
  case "$sec" in *rootless*) ;; *)
    echo "rootless is not among the security options: $sec" >&2
    return 1
    ;;
  esac
  mem_snapshot "idle, dockerd up"
}

step_hello_world() {
  in_worker docker run --rm "$HELLO_IMAGE" 2>&1 | tee "$OUT_DIR/hello-world.txt"
  grep -q "Hello from Docker!" "$OUT_DIR/hello-world.txt"
}

step_compose() {
  local pw out
  pw="$(openssl rand -hex 16)"
  echo "::add-mask::${pw}" >&3
  kubectl exec -i "$POD" -c worker -- sh -c 'cat >/tmp/compose.yaml' <"$HERE/compose.yaml"
  compose() { in_worker env POSTGRES_PASSWORD="$pw" docker compose -p kcheck -f /tmp/compose.yaml "$@"; }
  compose up --wait db
  out="$(compose run --rm client)"
  echo "SELECT 1 -> ${out}"
  # Port mapping: the published port must answer on the Pod's localhost.
  in_worker nc -z -w 5 127.0.0.1 15432 && echo "published 127.0.0.1:15432 answers from the worker slot"
  mem_snapshot "compose up (postgres running)"
  compose down --volumes
  [ "$out" = "1" ]
}

step_limits() {
  kubectl get pod "$POD" -o json >"$OUT_DIR/pod-live.json"
  if jq -e '[.. | objects | .privileged? // empty] | any(. == true)' "$OUT_DIR/pod-live.json" >/dev/null; then
    echo "privileged is set somewhere in the live Pod" >&2
    return 1
  fi
  # The Pod under test must itself run in a Kata VM, not only the probe Pod.
  jq -e --arg rc "kata-${HYPERVISOR}" '.spec.runtimeClassName == $rc' "$OUT_DIR/pod-live.json" >/dev/null
  local guest host
  guest="$(in_worker uname -r)"
  host="$(uname -r)"
  echo "node kernel: ${host}; kernel inside ${POD}: ${guest}"
  [ "$guest" != "$host" ]
  jq '.spec.containers[] | {name, securityContext}' "$OUT_DIR/pod-live.json" | tee "$OUT_DIR/security-context.json"
}

step_memory() { cat "$OUT_DIR/memory.txt"; }

collect() { # diagnostics, whether or not a step failed
  local d="$OUT_DIR/diag"
  mkdir -p "$d"
  kubectl describe pod "$POD" >"$d/describe-pod.txt" 2>&1
  kubectl logs "$POD" -c worker >"$d/worker.log" 2>&1
  kubectl logs "$POD" -c docker >"$d/docker.log" 2>&1
  sudo journalctl -u k3s -n 300 --no-pager 2>&1 | tee "$d/k3s-journal.txt" >/dev/null
  local c
  for c in worker docker; do
    kubectl exec "$POD" -c "$c" -- sh -c '
      echo "## dmesg"; dmesg 2>&1 | tail -n 60
      echo "## mount"; mount
      echo "## uid_map"; cat /proc/self/uid_map
      echo "## status"; grep -E "^(Cap|NoNewPrivs|Seccomp)" /proc/self/status
      echo "## mountinfo"; cat /proc/self/mountinfo
    ' >"$d/guest-${c}.txt" 2>&1
  done
}

summary() {
  {
    echo "## Kata rootless Docker check (${HYPERVISOR})"
    echo
    echo "| step | result |"
    echo "| --- | --- |"
    local s r
    for s in "${STEPS[@]}"; do
      r="$(awk -F'\t' -v s="$s" '$1 == s { print $2 }' "$OUT_DIR/results.tsv" 2>/dev/null)"
      echo "| ${s} | ${r:-not reached} |"
    done
    echo
    if [ "$(awk -F'\t' '$1 == "storage driver" { print $2 }' "$OUT_DIR/notes.tsv" 2>/dev/null)" = "vfs" ]; then
      echo "**Storage driver is vfs.** Layers are copied, not stacked."
      echo
    fi
    [ -f "$OUT_DIR/notes.tsv" ] && awk -F'\t' '{ print "- " $1 ": " $2 }' "$OUT_DIR/notes.tsv"
    echo
    if [ -f "$OUT_DIR/security-context.json" ]; then
      echo "Pod securityContext that passed (docker slot is the one the ladder moves):"
      echo '```json'
      cat "$OUT_DIR/security-context.json"
      echo '```'
    fi
    [ -f "$OUT_DIR/memory.txt" ] && {
      echo "Memory (no verdict):"
      echo '```'
      cat "$OUT_DIR/memory.txt"
      echo '```'
    }
    [ -f "$OUT_DIR/digests.txt" ] && {
      echo "Images pulled by the Kata install (as run):"
      echo '```'
      cat "$OUT_DIR/digests.txt"
      echo '```'
    }
    echo
    echo "This Pod has no NetworkPolicy, so a pass does **not** confirm isolation."
  } >>"$SUMMARY"
}

finish() {
  collect
  summary
}
trap finish EXIT

for s in "${STEPS[@]}"; do
  echo "::group::step ${s}"
  ( set -e; "step_${s//-/_}" )
  rc=$?
  echo "::endgroup::"
  if [ "$rc" -ne 0 ]; then
    record "$s" "FAILED"
    echo "::error::step ${s} failed"
    failed=1
    break
  fi
  record "$s" "passed"
done
exit "${failed:-0}"
