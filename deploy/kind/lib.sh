# shellcheck shell=bash
# Sourced by netpol.sh, smoke.sh, replicas.sh and upgrade.sh after they set
# NAMESPACE and RELEASE.

# kind_suite <name>: `step` prints "== <name>: <step>", `pass` and `fail`
# name the current step.
kind_suite() { suite="$1"; }
k() { kubectl -n "$NAMESPACE" "$@"; }
step() { current="$1"; echo; echo "== ${suite}: $*"; }
pass() { echo "PASS ${current}"; }
fail() { echo "FAIL ${current}: $*" >&2; exit 1; }

# The chart's werft.fullname for RELEASE.
kind_fullname() {
  local name="$RELEASE"
  case "$RELEASE" in *werft*) ;; *) name="${RELEASE}-werft" ;; esac
  name="${name:0:50}"
  printf '%s\n' "${name%-}"
}

# isolation_verdict <isolated|reachable|unproven>: fails unless the verdict
# line of the isolation-check hook the last install or upgrade ran, in the
# workers' namespace, says so.
isolation_verdict() {
  local log verdict namespace
  namespace="$(kind_worker_namespace)"
  log="$(kubectl -n "$namespace" logs "job/$(kind_fullname)-isolation-check")"
  echo "isolation check in ${namespace} (release ${NAMESPACE}):"
  echo "$log"
  verdict="${log##*$'\n'}"
  [ "$(jq -r .verdict <<<"$verdict")" = "$1" ] ||
    fail "the isolation check said ${verdict}, not $1"
  isolation_log="$log"
}

# The release's egress proxy Service, if there is one yet (and no cluster
# reads as none).
kind_proxy_service() {
  [ -f "$KUBECONFIG" ] || return 0
  k get svc "$(kind_fullname)-egress-proxy" --ignore-not-found -o name 2>/dev/null || true
}

# isolation_verdict_installed <kind_proxy_service before up.sh>: after up.sh.
# An install whose workers have a namespace of their own, rendered before
# any Service of the release existed (a first install, or one whose first
# try failed before making them), has no address to dial, and says to
# upgrade again; any other install or upgrade judges.
isolation_verdict_installed() {
  if [ -z "$1" ] && [ "$(kind_worker_namespace)" != "$NAMESPACE" ]; then
    isolation_verdict unproven
    grep -qF "UNPROVEN Not judged yet: this is the first install with a worker namespace of its own. Run helm upgrade once more with the same VERSION to judge." <<<"$isolation_log" ||
      fail "the isolation check does not say why it is unproven"
  else
    isolation_verdict isolated
  fi
}

# Sets created=1 when no kind cluster named CLUSTER_NAME exists, and refuses
# one that does unless REUSE_CLUSTER=1. A kind or docker error must not read
# as "no cluster": the teardown would then delete a cluster this run did not
# create.
kind_claim_cluster() {
  local clusters
  clusters="$(kind get clusters)"
  created=""
  # A here-string, not a pipe: under pipefail grep's early exit could read as
  # "no cluster".
  if grep -qx "$CLUSTER_NAME" <<<"$clusters"; then
    [ "${REUSE_CLUSTER:-}" = 1 ] || {
      echo "a cluster named ${CLUSTER_NAME} already exists; set CLUSTER_NAME, or REUSE_CLUSTER=1 to run on it" >&2
      exit 1
    }
  else
    # shellcheck disable=SC2034 # the caller's teardown reads it
    created=1
  fi
}

# The namespace the deployed scheduler launches workers in.
kind_worker_namespace() {
  k get "deploy/$(kind_fullname)-scheduler" \
    -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="EXECUTION_K8S_NAMESPACE")].value}'
}

# probe_pod <name> <labels> <sleep seconds> [namespace]: a busybox Pod
# (PROBE_IMAGE) with those labels, Ready, in NAMESPACE unless named. Callers
# dial addresses, not names: the probes themselves must not need DNS.
probe_pod() {
  local name="$1" labels="$2" sleep="$3" namespace="${4:-$NAMESPACE}"
  kubectl -n "$namespace" delete pod "$name" --ignore-not-found --wait >/dev/null
  kubectl -n "$namespace" apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: ${name}
  labels: {${labels}}
spec:
  automountServiceAccountToken: false
  terminationGracePeriodSeconds: 0
  restartPolicy: Never
  # Admitted under Pod Security restricted, which smoke.sh enforces.
  securityContext: {runAsNonRoot: true, runAsUser: 65534, runAsGroup: 65534, seccompProfile: {type: RuntimeDefault}}
  containers:
    - name: probe
      image: ${PROBE_IMAGE}
      command: ["sleep", "${sleep}"]
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: {drop: [ALL]}
EOF
  kubectl -n "$namespace" wait --for=condition=Ready "pod/${name}" --timeout=120s >/dev/null
}
