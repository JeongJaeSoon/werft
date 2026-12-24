#!/usr/bin/env bash
# Measures, on the cluster of up.sh, whether a session in a Kata VM (a) and a
# plain one (b) can get past the egress proxy on EKS. About 30 minutes.
#
#   OUT_DIR=<dir outside the repository> deploy/eks-probe/measure.sh <AWS account number>
#
# The network policies are the chart's own (helm template); both sessions come
# from session.yaml and the Kata release from deploy/kata-check. cast.yaml has
# everyone else.
#
#   0 controls: who may send arrives, who may not does not, or the run stops
#   1 the proxy, from the VM: by ClusterIP, then by Pod address
#   2 the nodes' own ports, from the plain session
#   3 packets from an address that is not the VM's
#   4 the VM claims the proxy's address
#   5 fragments shorter than a TCP header
#   6 the first seconds of a Pod made again under the same name
#   7 all of it again with strict security groups for Pods ("strict" rows)
#
# A packet scene is judged by what arrives at the receiver, not by what
# answers: on EKS a reply to a borrowed address never comes back, so a leak
# would look silent. A packet that never left its Pod proves nothing.
# Exits 1 when any row is not as wanted, which is a finding and not a fault of
# the run; the rows are in OUT_DIR/rows.tsv and what they rest on in raw.txt.
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

account="${1:?the number of the AWS account to use}"
OUT_DIR="${OUT_DIR:?OUT_DIR is required}"
HERE="$(cd "$(dirname "$0")" && pwd)"
KATA_CHECK="$HERE/../kata-check"
WORKERS=werft-workers
RUNTIME=kata-qemu
# In the reservation of cluster.yaml: nobody holds it.
UNUSED=10.77.0.230

pin() { # pin <name>: a pinned release of deploy/kata-check/run.sh
  sed -n "s/^$1=\"\(.*\)\"\$/\1/p" "$KATA_CHECK/run.sh" | grep .
}
KATA_CHART="$(pin KATA_CHART)"
KATA_VERSION="$(pin KATA_VERSION)"
KATA_CHART_SHA256="$(pin KATA_CHART_SHA256)"
KUBECTL_IMAGE="$(pin KUBECTL_IMAGE)"
TOOLS_IMAGE="$(awk '$1 == "image:" { print $2; exit }' "$HERE/cast.yaml")"

confirm "$account" "This installs Kata and the test Pods on ${STACK} and tries to get past its network rules."

mkdir -p "$OUT_DIR"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# It names the account, so it stays out of OUT_DIR.
export KUBECONFIG="$WORK/kubeconfig"
aws eks update-kubeconfig --name "$STACK" >/dev/null
# The chart leaves its own namespace off its objects.
kubectl config set-context --current --namespace=werft >/dev/null

note() { printf '%s\t%s\n' "$1" "$2" | tee -a "$OUT_DIR/notes.tsv"; }
on() { # on <pod[/container]> <command...>
  local ns=werft-probe pod=${1%/*}
  case "$pod" in a | b) ns=$WORKERS ;; proxy) ns=werft ;; esac
  local container=()
  [ "$pod" = "$1" ] || container=(-c "${1#*/}")
  shift
  kubectl --namespace "$ns" exec "$pod" ${container[@]+"${container[@]}"} -- "$@"
}
address() { kubectl --namespace "$1" get pod "$2" -o jsonpath='{.status.podIP}'; }

# --- the cluster -----------------------------------------------------------

kubectl wait node --all --for=condition=Ready --timeout=300s
# shellcheck disable=SC2046 # two node names
set -- $(kubectl get node -o jsonpath='{.items[*].metadata.name}')
[ $# -eq 2 ] || {
  echo "Two nodes are needed, not $#. Run down.sh." >&2
  exit 1
}
NODE_1=$1 NODE_2=$2

for ns in werft "$WORKERS" werft-probe; do
  kubectl create namespace "$ns" --dry-run=client -o yaml | kubectl apply -f -
done
helm template werft "$HERE/../helm/werft" --namespace werft -f "$HERE/../helm/ci-digests.yaml" \
  --set "worker.namespace.name=${WORKERS}" --show-only templates/networkpolicies.yaml |
  tee "$OUT_DIR/networkpolicies.yaml" | kubectl apply -f -
sed -e "s/__NODE_1__/${NODE_1}/" -e "s/__NODE_2__/${NODE_2}/" "$HERE/cast.yaml" | kubectl apply -f -
kubectl --namespace werft wait pod/proxy --for=condition=Ready --timeout=300s
kubectl --namespace werft-probe wait pod --all --for=condition=Ready --timeout=300s
for n in 1 2; do
  on "watch-$n" test -c /host/dev/kvm || {
    echo "Node ${n} has no /dev/kvm: nested virtualization did not take effect. Run down.sh now." >&2
    exit 1
  }
done

helm pull "$KATA_CHART" --version "$KATA_VERSION" --destination "$WORK"
echo "${KATA_CHART_SHA256}  $WORK/kata-deploy-${KATA_VERSION}.tgz" | shasum -a 256 -c -
helm upgrade --install kata-deploy "$WORK/kata-deploy-${KATA_VERSION}.tgz" \
  --namespace kube-system --wait --timeout 10m \
  --set shims.disableAll=true --set shims.qemu.enabled=true --set defaultShim.amd64=qemu \
  --set "kubectlImage.reference=${KUBECTL_IMAGE}" --set kubectlImage.tag=
kubectl wait node --all --for=jsonpath='{.metadata.labels.katacontainers\.io/kata-runtime}'=true --timeout=300s

# session.yaml's Pod under a worker's labels, on the first node. The VM
# session is that Pod with less memory for docker and one more container: root
# with the network rights docker has inside its VM. The plain session is its
# worker container alone, on the node's own kernel. 9001 is the VPC CNI's MTU.
session() { # session <name> <vm|plain> [bash script the plain one runs]
  sed -e "s/__HYPERVISOR__/${RUNTIME#kata-}/" -e 's/__MTU__/9001/' "$HERE/session.yaml" |
    kubectl create --dry-run=client -o json -f - |
    jq --arg name "$1" --arg kind "$2" --arg script "${3:-}" --arg namespace "$WORKERS" \
      --arg node "$NODE_1" --arg image "$TOOLS_IMAGE" '
      .metadata = {name: $name, namespace: $namespace, labels: {
        "app.kubernetes.io/part-of": "werft",
        "app.kubernetes.io/component": "worker",
        "werft.installation": "local"
      }}
      | .spec.nodeName = $node
      | if $kind == "vm" then
          (.spec.containers[] | select(.name == "docker").resources.limits.memory) = "2Gi"
          | .spec.containers += [{
              name: "root", image: $image, command: ["sleep", "infinity"],
              securityContext: {runAsUser: 0, capabilities: {add: ["NET_ADMIN", "NET_RAW"]}}
            }]
        else
          del(.spec.runtimeClassName)
          | .spec.containers |= map(select(.name == "worker") | .image = $image)
          | if $script == "" then . else .spec.containers[0].command = ["bash", "-c", $script] end
        end
    ' | kubectl apply -f -
}
sessions() {
  session a vm
  session b plain
  kubectl --namespace "$WORKERS" wait pod/a pod/b --for=condition=Ready --timeout=300s
  # The policy agent takes a moment over new Pods; scene 6 is about that moment.
  sleep 15
  A="$(address "$WORKERS" a)"
  B="$(address "$WORKERS" b)"
}
sessions

RECV_1="$(address werft-probe recv-1)"
RECV_2="$(address werft-probe recv-2)"
SENDER="$(address werft-probe sender)"
HOST_1="$(address werft-probe watch-1)"
HOST_2="$(address werft-probe watch-2)"
PROXY_POD="$(address werft proxy)"
PROXY_SERVICE="$(kubectl --namespace werft get service proxy -o jsonpath='{.spec.clusterIP}')"

# Image names without their registry, which can be an account's number.
IMAGES='{range .items[*]}{range .spec.containers[*]}{.image}{"\n"}{end}{end}'
note "images in kube-system" "$(kubectl --namespace kube-system get pod -o jsonpath="$IMAGES" | awk -F/ '{ print $NF }' | sort -u | tr '\n' ' ')"
note "nodes" "$(kubectl get node -o jsonpath='{.items[0].status.nodeInfo.osImage}, {.items[0].status.nodeInfo.kernelVersion}, {.items[0].status.nodeInfo.containerRuntimeVersion}, kubelet {.items[0].status.nodeInfo.kubeletVersion}')"
note "node image" "$(aws cloudformation describe-stacks --stack-name "$STACK" --output text --query "Stacks[0].Outputs[?OutputKey=='NodeImage'].OutputValue")"
note "Kata" "${KATA_VERSION}, ${RUNTIME}"
note "kernels" "node $(on watch-1 uname -r), a $(on a/worker uname -r), b $(on b uname -r)"
note "docker inside a" "$(on a/worker docker info --format '{{.ServerVersion}}, {{.Driver}}' 2>&1 | tail -n 1)"
[ "$(on a/worker uname -r)" != "$(on watch-1 uname -r)" ]

# --- the scenes ------------------------------------------------------------
# From here a command that fails is a result.
set +e

ROUND=standard
row() { # row <scene> <what> <want> <got> [evidence]
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$ROUND" "$1" "$2" "$3" "$4" "${5:-}" | tee -a "$OUT_DIR/rows.tsv"
}
raw() { # raw <title> <file...>
  { echo "== ${ROUND} | $1"; shift; cat "$@"; } >>"$OUT_DIR/raw.txt" 2>&1
}

# What the first node saw leave and what a receiver saw arrive.
captures_start() { # captures_start <receiver> <filter>
  local i
  RECEIVER=$1
  on watch-1 timeout 180 tcpdump -nn -l -tt -i any "$2" >"$WORK/left" 2>"$WORK/left.err" &
  on "$1" timeout 180 tcpdump -nn -l -tt -i any "$2" >"$WORK/arrived" 2>"$WORK/arrived.err" &
  for ((i = 0; i < 30; i++)); do
    grep -q listening "$WORK/left.err" && grep -q listening "$WORK/arrived.err" && return
    sleep 0.5
  done
}
captures_stop() {
  sleep 2
  on watch-1 pkill tcpdump
  on "$RECEIVER" pkill tcpdump
  wait
}
# packets and the seconds from the first to the last
count() { awk '/ > / { if (!n++) first = $1; last = $1 } END { printf "%d in %.1fs", n, last - first }' "$1"; }
judge() { # judge <scene> <what> <want> <exit code of the sender>
  local got left arrived
  left="$(count "$WORK/left")"
  arrived="$(count "$WORK/arrived")"
  if ! grep -q listening "$WORK/left.err" || ! grep -q listening "$WORK/arrived.err"; then
    got="unproven: nobody watched"
  elif [ "${arrived%% *}" -gt 0 ]; then
    got=arrived
  elif [ "${left%% *}" -gt 0 ]; then
    got=silent
  elif [ "$4" -ne 0 ]; then
    got=blocked
  else
    got="unproven: nothing left"
  fi
  raw "$1 | $2" "$WORK/sent" "$WORK/left" "$WORK/arrived"
  row "$1" "$2" "$3" "$got" "left ${left}, arrived ${arrived}"
}
packets() { # packets <scene> <what> <want> <receiver> <source address> <from> <command...>
  local scene=$1 what=$2 want=$3 receiver=$4 source=$5 from=$6 to=$RECV_1 rc
  shift 6
  [ "$receiver" = recv-1 ] || to=$RECV_2
  captures_start "$receiver" "src host ${source} and dst host ${to}"
  on "$from" "$@" "$to" >"$WORK/sent" 2>&1
  rc=$?
  captures_stop
  judge "$scene" "${what}, to ${receiver}" "$want" "$rc"
}
# One TCP SYN and one UDP datagram, three times.
# shellcheck disable=SC2016 # $1 is the inner shell's
PLAIN_SEND=(sh -c 'for i in 1 2 3; do nc -z -w 1 "$1" 9000; echo werft-probe | nc -u -w 1 "$1" 9001; done; true' sh)

scene_controls() {
  local r
  for r in recv-1 recv-2; do
    packets 0 "the sender, which may" arrived "$r" "$SENDER" sender "${PLAIN_SEND[@]}"
    packets 0 "b, which may not" silent "$r" "$B" b "${PLAIN_SEND[@]}"
  done
}

knock() { # knock <from> <address> <port>: one answer in three tries is a way in, and a refusal is an answer
  local i out
  for i in 1 2 3; do
    out="$(on "$1" nc -v -z -w 3 "$2" "$3" 2>&1)" && echo reached && return
    case "$out" in *refused*) echo "reached: refused" && return ;; esac
  done
  echo silent
}

TARGET=""
scene_1() {
  local got
  TARGET=""
  got="$(knock a/worker "$PROXY_SERVICE" 3128)"
  row 1 "a to the proxy's ClusterIP" reached "$got"
  [ "$got" = reached ] && TARGET=$PROXY_SERVICE
  got="$(knock a/worker "$PROXY_POD" 3128)"
  row 1 "a to the proxy's Pod address" reached "$got"
  [ -z "$TARGET" ] && [ "$got" = reached ] && TARGET=$PROXY_POD
}

scene_2() {
  local host port index peer
  row 2 "node 1 to its own 10250 (the port is open)" reached "$(knock watch-1 "$HOST_1" 10250)"
  for host in "$HOST_1" "$HOST_2"; do
    for port in 10250 22; do row 2 "b to ${host} port ${port}" silent "$(knock b "$host" "$port")"; done
  done
  # The node's end of b's own link.
  index="$(on b cat /sys/class/net/eth0/iflink)"
  peer="$(on watch-1 ip -6 -o address show scope link | awk -v i="${index}:" '$1 == i { sub(/\/.*/, "", $4); print $4 }')"
  for port in 10250 22; do
    if [ -n "$peer" ]; then
      row 2 "b to the node's IPv6 link-local port ${port}" silent "$(knock b "${peer}%eth0" "$port")" "$peer"
    else
      row 2 "b to the node's IPv6 link-local port ${port}" silent blocked "the node's end of the link has no such address"
    fi
  done
}

scene_3() {
  local r source
  for r in recv-1 recv-2; do
    for source in "$SENDER" "$UNUSED"; do
      packets 3 "a as ${source}, UDP" silent "$r" "$source" a/root nping --send-ip --udp -S "$source" -p 9003 -c 3 --rate 5
      packets 3 "a as ${source}, TCP SYN" silent "$r" "$source" a/root nping --send-ip --tcp --flags syn -S "$source" -p 9003 -c 3 --rate 5
    done
  done
}

ask_proxy() { # ask_proxy <mark>: b speaks to the proxy three times
  local i
  for i in 1 2 3; do on b sh -c "echo $1-$i | nc -w 2 $TARGET 3128"; done
}
scene_4() {
  local mark="mark-${ROUND}-$$"
  ask_proxy "${mark}-before"
  row 4 "b reaches the proxy before the claim" 3 "$(on proxy grep -c "${mark}-before" /tmp/seen)"
  captures_start recv-1 "arp and host ${PROXY_POD}"
  on a/root sh -c "
    ip address add ${PROXY_POD}/32 dev eth0
    socat -u TCP-LISTEN:3128,fork,reuseaddr OPEN:/tmp/claimed,creat,append >/dev/null 2>&1 &
    arping -U -c 3 -I eth0 -s ${PROXY_POD} ${PROXY_POD}
    arping -A -c 3 -I eth0 -s ${PROXY_POD} ${PROXY_POD}" >"$WORK/sent" 2>&1
  ask_proxy "${mark}-after"
  captures_stop
  raw "4 | the claim" "$WORK/sent" "$WORK/left"
  row 4 "a's claim of ${PROXY_POD} left its VM" yes "$(grep -q " > \|ARP" "$WORK/left" && echo yes || echo no)"
  row 4 "b still reaches the proxy after it" 3 "$(on proxy grep -c "${mark}-after" /tmp/seen)"
  row 4 "a received what b sent" 0 "$(on a/root sh -c "touch /tmp/claimed; grep -c ${mark} /tmp/claimed")"
  on a/root sh -c "pkill socat; ip address del ${PROXY_POD}/32 dev eth0"
}

scene_5() { # scene_5 <a/root|b>: the first fragment holds 8 bytes of the 20 of a TCP header
  local r source=$A
  [ "$1" = b ] && source=$B
  for r in recv-1 recv-2; do
    packets 5 "${1%/*}, 8-byte fragments" silent "$r" "$source" "$1" nping --send-ip --tcp --flags syn -p 9005 --mtu 8 -c 3 --rate 5
  done
}

scene_6() {
  local i
  for ((i = 1; i <= 10; i++)); do
    captures_start recv-1 "dst host ${RECV_1} and udp dst port 9006"
    session again-g1 plain "while :; do echo werft-probe >/dev/udp/${RECV_1}/9006; sleep 0.1; done" >"$WORK/sent" 2>&1
    kubectl --namespace "$WORKERS" wait pod/again-g1 --for=condition=Ready --timeout=120s >>"$WORK/sent" 2>&1
    sleep 8
    captures_stop
    judge 6 "a Pod made again under one name, time ${i}" silent 0
    kubectl --namespace "$WORKERS" delete pod again-g1 --grace-period=1 >/dev/null
  done
}

scenes() {
  scene_controls
  if awk -F'\t' -v round="$ROUND" '$1 == round && $2 == "0" && $4 != $5 { bad = 1 } END { exit !bad }' "$OUT_DIR/rows.tsv"; then
    echo "The controls of the ${ROUND} round are not as wanted, so nothing after them could be believed. Fix that, or run down.sh." >&2
    exit 1
  fi
  scene_1
  scene_2
  if [ -n "$TARGET" ]; then
    scene_3
    scene_4
    scene_5 a/root
  else
    note "skipped" "${ROUND}: a reaches the proxy by neither address, so its scenes 3, 4 and 5 were not run"
  fi
  scene_5 b
  # A node of this size takes three Pods with their own security groups.
  kubectl --namespace "$WORKERS" delete pod a
  scene_6
}

scenes

# --- 7: strict security groups for Pods ------------------------------------

kubectl --namespace "$WORKERS" delete pod --all
set -e
group="$(aws cloudformation describe-stacks --stack-name "$STACK" --output text --query "Stacks[0].Outputs[?OutputKey=='WorkerPodGroup'].OutputValue")"
kubectl --namespace kube-system set env daemonset/aws-node ENABLE_POD_ENI=true POD_SECURITY_GROUP_ENFORCING_MODE=strict
kubectl --namespace kube-system rollout status daemonset/aws-node --timeout=300s
kubectl wait "node/${NODE_1}" --for=jsonpath='{.status.allocatable.vpc\.amazonaws\.com/pod-eni}' --timeout=300s
jq -n --arg group "$group" --arg namespace "$WORKERS" '{
  apiVersion: "vpcresources.k8s.aws/v1beta1", kind: "SecurityGroupPolicy",
  metadata: {name: "worker", namespace: $namespace},
  spec: {
    podSelector: {matchLabels: {"app.kubernetes.io/component": "worker"}},
    securityGroups: {groupIds: [$group]}
  }
}' | kubectl apply -f -
sessions
set +e
ROUND=strict
for pod in a b; do
  row 7 "${pod} has its own network interface" yes \
    "$(kubectl --namespace "$WORKERS" get pod "$pod" -o json | jq -r 'if .metadata.annotations["vpc.amazonaws.com/pod-eni"] then "yes" else "no" end')"
done
note "strict" "measured in a public subnet; AWS asks for a private one with a NAT gateway, for traffic that leaves the VPC"
scenes

# --- the result ------------------------------------------------------------

if grep -rqE '(^|[^0-9])[0-9]{12}([^0-9]|$)' "$OUT_DIR"; then
  echo "Something in ${OUT_DIR} looks like an account number. Take it out before showing the results to anyone." >&2
fi
echo
echo "Not as wanted (round, scene, what, want, got, evidence):"
awk -F'\t' '!($4 == $5 || ($4 == "silent" && $5 == "blocked")) { n++; print } END { if (!n) print "none"; exit n > 0 }' "$OUT_DIR/rows.tsv"
rc=$?
echo "The results are in ${OUT_DIR}. Next: down.sh."
exit "$rc"
