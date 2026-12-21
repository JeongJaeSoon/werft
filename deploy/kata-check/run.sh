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
STEPS=(kvm k3s kata kata-pod probe)
DOCKER_IMAGE="docker:29.10.2-dind-rootless@sha256:e56c5ebc87cf108b571f65b11955793eeeda593c7ef40565e368a222c28f9ad9"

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

probe_pod() { # probe_pod <name> <runtimeClass or ""> <uid> <script>
  local rc_line="" sc
  [ -n "$2" ] && rc_line="  runtimeClassName: $2"
  if [ "$3" = 0 ]; then
    sc='{"runAsUser": 0, "privileged": false}'
  else
    sc='{"runAsNonRoot": true, "runAsUser": 1000, "runAsGroup": 1000, "privileged": false, "allowPrivilegeEscalation": true, "readOnlyRootFilesystem": true, "capabilities": {"drop": ["ALL"], "add": ["SETUID", "SETGID"]}, "seccompProfile": {"type": "RuntimeDefault"}}'
  fi
  kubectl apply -f - <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: $1
spec:
${rc_line}
  automountServiceAccountToken: false
  restartPolicy: Never
  containers:
    - name: probe
      image: ${DOCKER_IMAGE}
      command: ["sh", "-c", $(jq -Rn --arg s "$4" '$s')]
      securityContext: ${sc}
EOF
  kubectl wait pod/"$1" --for=jsonpath='{.status.phase}'=Succeeded --timeout=300s || true
  echo "===== $1 ($2, uid $3) ====="
  kubectl logs "$1" | tee "$OUT_DIR/probe-$1.txt"
}

step_probe() {
  local inside='
    echo "## id"; id
    echo "## ls"; ls -ln /usr/bin/newuidmap /usr/bin/newgidmap
    echo "## subuid"; cat /etc/subuid; echo "## subgid"; cat /etc/subgid
    echo "## status"; grep -E "^(Cap|NoNewPrivs|Seccomp)" /proc/self/status
    echo "## root mount"; grep -E " / " /proc/self/mountinfo
    echo "## unshare map"; unshare -U sh -c "sleep 3" & p=$!; sleep 1
    newuidmap $p 0 1000 1 1 100000 65536; echo "newuidmap rc=$?"
    newgidmap $p 0 1000 1 1 100000 65536; echo "newgidmap rc=$?"
    cat /proc/$p/uid_map; wait $p'
  local xattr='
    echo "## status"; grep -E "^Cap" /proc/self/status
    echo "## root mount"; grep -E " / " /proc/self/mountinfo
    apk add --no-cache libcap-utils >/dev/null 2>&1 && echo "libcap-utils installed" || echo "apk add failed"
    echo "## getcap"; getcap /usr/bin/newuidmap /usr/bin/newgidmap; echo "getcap rc=$?"
    echo "## ls"; ls -ln /usr/bin/newuidmap /usr/bin/newgidmap'
  probe_pod probe-kata-1000 "kata-${HYPERVISOR}" 1000 "$inside"
  probe_pod probe-runc-1000 "" 1000 "$inside"
  probe_pod probe-kata-root "kata-${HYPERVISOR}" 0 "$xattr"
  probe_pod probe-runc-root "" 0 "$xattr"
  # What the image itself ships, read on the node without any runtime.
  local mnt
  mnt="$(mktemp -d)"
  sudo k3s ctr -n k8s.io images ls -q | grep e56c5ebc
  sudo k3s ctr -n k8s.io images mount "$(sudo k3s ctr -n k8s.io images ls -q | grep -m1 e56c5ebc)" "$mnt"
  echo "===== image on the node ====="
  {
    ls -ln "$mnt/usr/bin/newuidmap" "$mnt/usr/bin/newgidmap"
    getcap "$mnt/usr/bin/newuidmap" "$mnt/usr/bin/newgidmap"
    echo "getcap rc=$?"
  } | tee "$OUT_DIR/probe-image.txt"
  sudo k3s ctr -n k8s.io images unmount "$mnt" || true
}

step_dockerd() {
  sed -e "s/__HYPERVISOR__/${HYPERVISOR}/" -e "s/__MTU__/$(cat "$OUT_DIR/mtu")/" \
    "$HERE/pod.yaml" | kubectl apply -f -
  kubectl wait pod/"$POD" --for=condition=Ready --timeout=300s
  local i
  for ((i = 0; i < 36; i++)); do
    if in_worker docker info >"$OUT_DIR/docker-info.txt" 2>&1; then
      break
    fi
    if [ "$(kubectl get pod "$POD" -o jsonpath='{.status.containerStatuses[?(@.name=="docker")].state.terminated.reason}')" != "" ]; then
      echo "the docker container exited" >&2
      return 1
    fi
    sleep 5
  done
  [ "$i" -lt 36 ]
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
    exit 1
  fi
  record "$s" "passed"
done
