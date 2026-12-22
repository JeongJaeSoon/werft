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
PG_IMAGE="postgres:18-alpine@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5"
DIND_IMAGE="docker:29.10.2-dind@sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c"
# probe-mode picks one of the two remaining paths (94S-3296):
#   rootless: tun + Localhost seccomp + guest seccomp on + setuid image, plus
#             hostUsers: false and procMount: Unmasked (pod-userns.yaml)
#   rootful:  dockerd as root in a privileged docker slot, with Kata's
#             privileged_without_host_devices = true (pod-rootful.yaml)
PROBE_MODE="$(cat "$HERE/probe-mode")"
case "$PROBE_MODE" in
rootless)
  POD_FILE=pod-userns.yaml
  STEPS=(kvm k3s features kata kata-pod image seccomp-on tun-plugin dockerd hello-world build compose limits memory)
  ;;
rootful)
  POD_FILE=pod-rootful.yaml
  STEPS=(kvm k3s features kata kata-pod no-host-devices dockerd-rootful hello-world build compose guest-devices limits memory)
  ;;
*)
  echo "probe-mode must be rootless or rootful, not '${PROBE_MODE}'" >&2
  exit 1
  ;;
esac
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

KATA_CONFIG="/opt/kata/share/defaults/kata-containers/runtimes/qemu/configuration-qemu.toml"
TUN_PLUGIN_IMAGE="ghcr.io/squat/generic-device-plugin:latest@sha256:80bb979734d44e73c1a1905c93c9d84a41dcfd1713b71de16650c66188ae6d55"
SECCOMP_LOCAL="kata-check/seccomp-docker-userns.json"

host_snapshot() { # host_snapshot <label>: the node's network devices and who holds /dev/net/tun
  {
    echo "## ${1}: ip -o link"
    ip -o link | awk -F': ' '{ print $2 }' | sort
    echo "## ${1}: ip tuntap show"
    ip tuntap show | sort
    echo "## ${1}: processes holding /dev/net/tun"
    sudo find /proc/[0-9]*/fd -lname /dev/net/tun 2>/dev/null | cut -d/ -f3 | sort -u |
      while read -r pid; do echo "${pid} $(cat /proc/"$pid"/comm 2>/dev/null)"; done | sort -k2
  } >"$OUT_DIR/host-${1}.txt"
  cat "$OUT_DIR/host-${1}.txt"
}

step_seccomp_on() { # 94S-3530: guest seccomp on for every Kata Pod from here
  sudo sed -i -E 's/^(\s*)disable_guest_seccomp\s*=.*/\1disable_guest_seccomp = false/' "$KATA_CONFIG"
  sudo grep -n disable_guest_seccomp "$KATA_CONFIG"
  sudo install -D -m 0644 "$HERE/seccomp-docker-userns.json" "/var/lib/kubelet/seccomp/${SECCOMP_LOCAL}"
}

step_tun_plugin() { # a device plugin that hands out the node's /dev/net/tun path, nothing else
  kubectl apply -f - <<EOF
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: tun-device-plugin
  namespace: kube-system
spec:
  selector:
    matchLabels: {app: tun-device-plugin}
  template:
    metadata:
      labels: {app: tun-device-plugin}
    spec:
      priorityClassName: system-node-critical
      containers:
        - name: plugin
          image: ${TUN_PLUGIN_IMAGE}
          args:
            - --device
            - '{"name": "tun", "groups": [{"count": 4, "paths": [{"path": "/dev/net/tun"}]}]}'
          securityContext:
            privileged: true
          volumeMounts:
            - {name: device-plugins, mountPath: /var/lib/kubelet/device-plugins}
            - {name: dev, mountPath: /dev}
      volumes:
        - {name: device-plugins, hostPath: {path: /var/lib/kubelet/device-plugins}}
        - {name: dev, hostPath: {path: /dev}}
EOF
  kubectl -n kube-system rollout status ds/tun-device-plugin --timeout=300s
  local i
  for ((i = 0; i < 30; i++)); do
    [ "$(kubectl get node -o jsonpath='{.items[0].status.allocatable.devic\.es/tun}')" = "4" ] && break
    sleep 5
  done
  kubectl get node -o jsonpath='{.items[0].status.allocatable}'
  echo
  [ "$i" -lt 30 ]
  kubectl get pods -A -o jsonpath='{range .items[*]}{range .status.containerStatuses[*]}{.image} {.imageID}{"\n"}{end}{end}' |
    grep generic-device-plugin | tee -a "$OUT_DIR/digests.txt"
}

userns_pod() { # userns_pod <name> <seccompProfile json>: what the docker slot can do before dockerd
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
      image: ${SETUID_IMAGE}
      imagePullPolicy: Never
      command:
        - sh
        - -c
        - |
          grep -E '^(Seccomp|Seccomp_filters|NoNewPrivs|CapBnd)' /proc/self/status
          ls -l /dev/net/tun
          for f in "-U" "-U -m" "-U -n" "-U -m -n -p -f"; do
            unshare \$f -r true 2>&1 && echo "unshare \$f: ok" || echo "unshare \$f: refused"
          done
      securityContext: {"runAsNonRoot": true, "runAsUser": 1000, "runAsGroup": 1000, "allowPrivilegeEscalation": true, "capabilities": {"drop": ["ALL"], "add": ["SETUID", "SETGID"]}, "seccompProfile": $2}
      resources:
        limits: {devic.es/tun: "1"}
EOF
  kubectl wait pod/"$1" --for=jsonpath='{.status.phase}'=Succeeded --timeout=300s || true
  echo "== $1 (seccompProfile: $2)"
  kubectl logs "$1"
}

step_userns() {
  {
    userns_pod userns-default '{"type": "RuntimeDefault"}'
    userns_pod userns-local "{\"type\": \"Localhost\", \"localhostProfile\": \"${SECCOMP_LOCAL}\"}"
  } 2>&1 | tee "$OUT_DIR/userns.txt"
}

start_docker_pod() { # start_docker_pod <seccompProfile json>: 0 when docker info answers
  kubectl delete pod "$POD" --ignore-not-found --wait=true
  sed -e "s/__HYPERVISOR__/${HYPERVISOR}/" -e "s/__MTU__/$(cat "$OUT_DIR/mtu")/" \
    -e "s|__SECCOMP__|$1|" "$HERE/$POD_FILE" | kubectl apply -f -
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
  host_snapshot before-docker
  local sc ok=""
  for sc in '{"type": "RuntimeDefault"}' "{\"type\": \"Localhost\", \"localhostProfile\": \"${SECCOMP_LOCAL}\"}"; do
    echo "===== docker slot seccompProfile: ${sc}"
    if start_docker_pod "$sc"; then
      ok="$sc"
      note "docker slot seccompProfile" "$sc"
      break
    fi
    {
      echo "seccompProfile ${sc} FAILED"
      kubectl logs "$POD" -c docker 2>&1 | tail -n 6
    } | tee -a "$OUT_DIR/seccomp-attempts.txt"
  done
  [ -n "$ok" ]
  cat "$OUT_DIR/docker-info.txt"
  kubectl exec "$POD" -c docker -- sh -c '
    echo "## guest kernel"; uname -r
    echo "## docker slot status"; grep -E "^(Seccomp|Seccomp_filters|CapBnd|CapEff)" /proc/self/status
    echo "## /dev/net/tun in the docker slot"; ls -l /dev/net/tun; cat /sys/class/misc/tun/dev
    echo "## /proc mounts in the docker slot (masked paths over /proc)"; grep " /proc" /proc/self/mountinfo
    pid="$(cat "$(find / -xdev -name child_pid -path "*rootless*" 2>/dev/null | head -n 1)")"
    echo "## tap0 inside the rootlesskit child namespace (pid ${pid})"
    nsenter -U -n -t "$pid" --preserve-credentials ip -d link show tap0
    echo "## who holds /dev/net/tun in the guest"
    for p in /proc/[0-9]*; do ls -l "$p"/fd 2>/dev/null | grep -q net/tun && echo "${p#/proc/} $(cat "$p"/comm)"; done
  ' 2>&1 | tee "$OUT_DIR/guest-tun.txt" || true
  host_snapshot after-dockerd
  local sec
  sec="$(in_worker docker info --format '{{.SecurityOptions}}')"
  note "docker security options" "$sec"
  note "storage driver" "$(in_worker docker info --format '{{.Driver}}')"
  case "$sec" in *rootless*) ;; *)
    echo "rootless is not among the security options: $sec" >&2
    return 1
    ;;
  esac
  mem_snapshot "idle, dockerd up"
}

step_features() { # whether this Kubernetes has the user namespace gates on (apiserver and kubelet)
  local node
  node="$(kubectl get node -o jsonpath='{.items[0].metadata.name}')"
  {
    kubectl version 2>&1
    echo "## apiserver"
    kubectl get --raw /metrics | grep -E '^kubernetes_feature_enabled\{name="(UserNamespacesSupport|UserNamespacesPodSecurityStandards|ProcMountType)"'
    echo "## kubelet"
    kubectl get --raw "/api/v1/nodes/${node}/proxy/metrics" | grep -E '^kubernetes_feature_enabled\{name="(UserNamespacesSupport|ProcMountType)"'
    echo "## containerd"
    sudo k3s ctr version
  } 2>&1 | tee "$OUT_DIR/features.txt"
}

step_no_host_devices() { # Kata's containerd runtime gets privileged_without_host_devices = true
  local f files
  sudo grep -rIl "runtimes.*kata-${HYPERVISOR}" /var/lib/rancher/k3s/agent/etc/containerd/ | tee "$OUT_DIR/containerd-files.txt"
  files="$(cat "$OUT_DIR/containerd-files.txt")"
  [ -n "$files" ]
  for f in $files; do
    echo "===== $f (before)"
    sudo grep -n -A8 "kata-${HYPERVISOR}" "$f"
  done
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
      echo "===== $f (after)"
      sudo grep -n -A8 "kata-${HYPERVISOR}" "$f"
    done
    sudo systemctl restart k3s
    local i
    for ((i = 0; i < 60; i++)); do kubectl get node >/dev/null 2>&1 && break; sleep 5; done
    kubectl wait node --all --for=condition=Ready --timeout=300s
    note "privileged_without_host_devices" "written by the probe, k3s restarted"
  fi
  sudo k3s crictl info | jq --arg r "kata-${HYPERVISOR}" '[.. | objects | select(has($r)) | .[$r]] | .[0]' | tee "$OUT_DIR/kata-runtime-config.json"
  jq -e '(.privileged_without_host_devices // .privilegedWithoutHostDevices) == true' "$OUT_DIR/kata-runtime-config.json" >/dev/null
}

step_dockerd_rootful() {
  host_snapshot before-docker
  start_docker_pod ""
  cat "$OUT_DIR/docker-info.txt"
  host_snapshot after-dockerd
  note "docker security options" "$(in_worker docker info --format '{{.SecurityOptions}}')"
  note "storage driver" "$(in_worker docker info --format '{{.Driver}}')"
  mem_snapshot "idle, dockerd up"
}

step_guest_devices() { # what the privileged slot sees in the guest, against the node's own devices
  {
    echo "## node: ls /dev"
    ls /dev | sort
    echo "## node: /proc/partitions"
    cat /proc/partitions
    echo "## docker slot (guest): uname -r"
    kubectl exec "$POD" -c docker -- uname -r
    echo "## docker slot (guest): ls /dev"
    kubectl exec "$POD" -c docker -- sh -c 'ls /dev | sort'
    echo "## docker slot (guest): /proc/partitions"
    kubectl exec "$POD" -c docker -- cat /proc/partitions
    echo "## docker slot (guest): status"
    kubectl exec "$POD" -c docker -- grep -E '^(Cap|Seccomp)' /proc/self/status
    echo "## node devices that also appear in the guest (by name)"
    comm -12 <(ls /dev | sort) <(kubectl exec "$POD" -c docker -- sh -c 'ls /dev | sort')
    echo "## /dev/kvm in the guest"
    kubectl exec "$POD" -c docker -- ls -l /dev/kvm 2>&1 || true
  } 2>&1 | tee "$OUT_DIR/guest-devices.txt"
}

step_build() { # a build with a RUN line, so the daemon starts a container to build
  printf 'FROM %s\nRUN echo built-inside-kata > /built\n' "$PG_IMAGE" |
    kubectl exec -i "$POD" -c worker -- docker build --progress=plain -t kcheck-build:local - 2>&1 | tee "$OUT_DIR/build.txt"
  local out
  out="$(in_worker docker run --rm kcheck-build:local cat /built)"
  echo "run of the built image -> ${out}" | tee -a "$OUT_DIR/build.txt"
  [ "$out" = "built-inside-kata" ]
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
  host_snapshot during-compose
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
  if [ "$PROBE_MODE" = rootless ] && jq -e '[.. | objects | .privileged? // empty] | any(. == true)' "$OUT_DIR/pod-live.json" >/dev/null; then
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
