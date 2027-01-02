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

# isolation_verdict <isolated|reachable|unproven> [-vm]: fails unless the
# verdict line of the isolation-check hook the last install or upgrade ran, in
# the workers' namespace, says so. With -vm, the Job of the highest level.
isolation_verdict() {
  local log verdict namespace
  namespace="$(kind_worker_namespace)"
  log="$(kubectl -n "$namespace" logs "job/$(kind_fullname)-isolation-check${2:-}")"
  echo "isolation-check${2:-} Job in ${namespace} (release ${NAMESPACE}):"
  echo "$log"
  verdict="${log##*$'\n'}"
  [ "$(jq -r .verdict <<<"$verdict")" = "$1" ] ||
    fail "the isolation-check${2:-} Job said ${verdict}, not $1"
  isolation_log="$log"
}

# isolation_rerun <name> [CONTROL]: runs the installed isolation-check Job's
# Pod again as Job `<fullname>-isolation-<name>` in the workers' namespace,
# its CONTROL address replaced when one is given, and sets rerun_log and
# rerun_verdict (the log's last line). The Job is deleted afterwards.
isolation_rerun() {
  local namespace job copy
  namespace="$(kind_worker_namespace)"
  job="$(kind_fullname)-isolation-$1"
  copy="$(kubectl -n "$namespace" get job "$(kind_fullname)-isolation-check" -o json |
    jq --arg name "$job" --arg control "${2:-}" '
      {apiVersion, kind,
       metadata: {name: $name, labels: .metadata.labels},
       spec: (.spec | del(.selector, .manualSelector)
         | .template.metadata.labels |= with_entries(
             select(.key | test("controller-uid|job-name") | not))
         | if $control == "" then . else
             .template.spec.containers[0].env |= map(
               if .name == "CONTROL" then {name, value: $control} else . end)
           end)}')"
  kubectl -n "$namespace" delete job "$job" --ignore-not-found --wait >/dev/null
  kubectl -n "$namespace" apply -f - >/dev/null <<<"$copy"
  kubectl -n "$namespace" wait --for=condition=Complete "job/$job" --timeout=180s >/dev/null ||
    fail "the isolation check copy ${job} did not finish"
  rerun_log="$(kubectl -n "$namespace" logs "job/$job")"
  rerun_verdict="${rerun_log##*$'\n'}"
  echo "isolation-check copy ${job}${2:+ (CONTROL ${2})}:"
  echo "$rerun_log"
  kubectl -n "$namespace" delete job "$job" --wait=false >/dev/null
}

# isolation_runtime <RuntimeClass> [-vm]: fails unless the Pod of that
# isolation-check Job names the class.
isolation_runtime() {
  local namespace named
  namespace="$(kind_worker_namespace)"
  named="$(kubectl -n "$namespace" get pods -l "job-name=$(kind_fullname)-isolation-check${2:-}" \
    -o jsonpath='{.items[*].spec.runtimeClassName}')"
  echo "isolation-check${2:-} Pod runtimeClassName: '${named}'"
  [ "$named" = "$1" ] ||
    fail "the isolation-check${2:-} Pod names runtimeClassName '${named}', not '$1'"
}

# handoff_matches: with the workers in a namespace of their own, the
# isolation-check-targets hook handed over the ClusterIPs the cluster gave the
# egress proxy and the api, not any other address.
handoff_matches() {
  local namespace proxy api handed
  namespace="$(kind_worker_namespace)"
  [ "$namespace" != "$NAMESPACE" ] || return 0
  proxy="$(k get svc "$(kind_fullname)-egress-proxy" -o jsonpath='{.spec.clusterIP}'):3128"
  api="api=$(k get svc "$(kind_fullname)-api" -o jsonpath='{.spec.clusterIP}'):3000"
  handed="$(kubectl -n "$namespace" get configmap "$(kind_fullname)-isolation-handoff" -o jsonpath='{.data.PROXY}')"
  [ "$handed" = "$proxy" ] ||
    fail "the isolation check was handed ${handed}, the egress proxy is at ${proxy}"
  handed="$(kubectl -n "$namespace" get configmap "$(kind_fullname)-isolation-handoff" -o jsonpath='{.data.CLOSED}')"
  case "$handed" in
    "$api "*) ;;
    *) fail "the isolation check was handed ${handed}, the api is at ${api}" ;;
  esac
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

# kind_console <port> <method> <path> [body]: the api on that local port, asked
# as the first owner signed in (kind_release_key's ${auth}.approve).
kind_console() {
  local answered
  answered="$(curl -sS --fail-with-body --max-time 10 -X "$2" "http://127.0.0.1:$1$3" -H @"${auth:?}.approve" \
    -H "Idempotency-Key: $(openssl rand -hex 16)" ${4:+-H 'Content-Type: application/json' -d "$4"})" ||
    { echo "$2 $3: ${answered}" >&2; return 1; }
  printf '%s\n' "$answered"
}

# kind_dm_agent <port>: sets agent to the checks' agent, with its one-to-one
# conversations on. kind has no Slack, so a DM on the web is how a check there
# has the conversation runtimes run a turn.
kind_dm_agent() {
  local mode
  agent="$KIND_AGENT_ID"
  kind_console "$1" PUT "/v1/agents/${agent}/dm/settings" '{"dm_enabled":true}' >/dev/null
  # On is reached from shadow only. upgrade.sh calls this on the release it
  # starts from, which answers this address from v0.8.0 on.
  for mode in shadow on; do
    kind_console "$1" POST "/v1/agents/${agent}/slack/conversation/rollout" "{\"rollout\":\"${mode}\"}" >/dev/null
  done
}

# kind_dm_thread: prints a new topic of that agent's DM, which must have had a
# message. Messages outside a thread are one talk, whose turns run one at a
# time; a DM that must run beside another needs a topic of its own, and only
# Slack or the agent's work opens one. Names no column newer than v0.7.0.
kind_dm_thread() {
  k exec deploy/postgres -- psql -U postgres -d sessions -v ON_ERROR_STOP=1 -qAtc \
    "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind)
     SELECT gen_random_uuid(), workspace_id, agent_id, conversation_id, conversation_kind
     FROM conversation_topics WHERE agent_id = '${agent}' AND conversation_kind = 'dm' LIMIT 1
     RETURNING id" </dev/null
}

# out_of_mesh <namespace> <pod>: fails unless the Pod has no istio-proxy or
# istio-init container (1.31 and later inject the proxy as a native sidecar)
# and carries both labels that keep it out.
out_of_mesh() {
  local spec
  spec="$(kubectl -n "$1" get pod "$2" -o json)"
  echo "$2 containers: $(jq -c '[.spec.initContainers[]?.name, .spec.containers[].name]' <<<"$spec")"
  echo "$2 mesh labels: $(jq -c '.metadata.labels | {"sidecar.istio.io/inject", "istio.io/dataplane-mode"}' <<<"$spec")"
  jq -e '[.spec.initContainers[]?.name, .spec.containers[].name]
    | all(. != "istio-proxy" and . != "istio-init")' <<<"$spec" >/dev/null ||
    fail "$2 in $1 was given an istio-proxy sidecar or its istio-init"
  jq -e '.metadata.labels["sidecar.istio.io/inject"] == "false" and
    .metadata.labels["istio.io/dataplane-mode"] == "none"' <<<"$spec" >/dev/null ||
    fail "$2 in $1 lacks the labels that keep it out of the mesh"
}

# all_out_of_mesh <namespace> <label selector>: out_of_mesh for every Ready Pod
# with that label that is not terminating; fails when there is none.
all_out_of_mesh() {
  local pods pod
  pods="$(kubectl -n "$1" get pods -l "$2" -o json | jq -r '.items[]
    | select(.metadata.deletionTimestamp == null and
        any(.status.conditions[]?; .type == "Ready" and .status == "True"))
    | .metadata.name')"
  [ -n "$pods" ] || fail "no Ready Pod with $2 in $1"
  for pod in $pods; do out_of_mesh "$1" "$pod"; done
}

# injection_on <namespace>: fails unless Istio's injector is asked to serve it.
injection_on() {
  [ "$(kubectl get namespace "$1" -o jsonpath='{.metadata.labels.istio-injection}')" = enabled ] ||
    fail "namespace $1 lost istio-injection=enabled: its Pods prove nothing"
}

# webhook_retry <command...>: the command's stdout, run again for up to 120s
# while it fails because an admission webhook does not answer yet. Any other
# failure returns at once.
webhook_retry() {
  local deadline=$((SECONDS + 120)) errors="$STATE_DIR/webhook.err" out
  until out="$("$@" 2>"$errors")"; do
    { grep -q "failed calling webhook" "$errors" && [ "$SECONDS" -lt "$deadline" ]; } || {
      cat "$errors" >&2
      return 1
    }
    sleep 3
  done
  printf '%s\n' "$out"
}

# probe_pod <name> <labels> <sleep seconds> [namespace]: a busybox Pod
# (PROBE_IMAGE) with those labels, Ready, in NAMESPACE unless named. Callers
# dial addresses, not names: the probes themselves must not need DNS.
probe_pod() {
  local name="$1" labels="$2" sleep="$3" namespace="${4:-$NAMESPACE}" host_users="${5:-true}"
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
  hostUsers: ${host_users}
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

# docker_rules <pod json> <policy name prefix>: the docker namespace's rules
# as the API server compiles and runs them, in server dry-runs that start
# nothing. The docker session Pod as the scheduler makes it is admitted; each
# copy that breaks one rule is refused by that policy.
docker_rules() {
  local pod="$1" policy="$2" out
  local d='(.spec.containers[] | select(.name == "docker"))'
  local w='(.spec.containers[] | select(.name == "worker"))'
  local start='(.volumeMounts[] | select(.name == "docker-start"))'
  out="$(kubectl create --dry-run=server -o name -f - <<<"$pod" 2>&1)" ||
    fail "the docker session Pod is refused: ${out}"
  echo "admitted: the docker session Pod"
  docker_refused "another ConfigMap" '(.spec.volumes[] | select(.name == "docker-start") | .configMap.name) = "another-script"'
  docker_refused "another command" "${d}.command = [\"/bin/sh\", \"-c\", \"dockerd\"]"
  docker_refused "no command" "del(${d}.command)"
  docker_refused "args" "${d}.args = [\"--debug\"]"
  docker_refused "a writable script mount" "(${d} | ${start}.readOnly) = false"
  docker_refused "part of the script mounted" "(${d} | ${start}.subPath) = \"docker-start.sh\""
  docker_refused "a mount over the script" "${d}.volumeMounts += [{\"name\": \"docker-sock\", \"mountPath\": \"/opt/werft-docker/docker-start.sh\"}]"
  docker_refused "an exec probe" "${d}.livenessProbe = {\"exec\": {\"command\": [\"true\"]}}"
  docker_refused "an env the rules do not name" "${d}.env += [{\"name\": \"WERFT_DOCKER_DEV_DIR\", \"value\": \"/tmp\"}]"
  docker_refused "docker env from a ConfigMap" "${d}.envFrom = [{\"configMapRef\": {\"name\": \"docker-env\"}}]"
  docker_refused "a named docker env from elsewhere" "${d}.env += [{\"name\": \"HTTPS_PROXY\", \"valueFrom\": {\"fieldRef\": {\"fieldPath\": \"status.podIP\"}}}]"
  docker_refused "worker env from a ConfigMap" "${w}.envFrom = [{\"configMapRef\": {\"name\": \"docker-env\"}}]"
  docker_refused "another DOCKER_HOST" "(${w}.env[] | select(.name == \"DOCKER_HOST\") | .value) = \"tcp://10.0.0.1:2375\""
  docker_refused "another image" "${d}.image = \"docker@sha256:\" + (\"0\" * 64)"
  local i='.spec.initContainers[0]'
  docker_refused "no init container" "del(.spec.initContainers)"
  docker_refused "a second init container" ".spec.initContainers += [${i} | .name = \"docker-disk-2\"]"
  docker_refused "an init container of another name" "${i}.name = \"disk\""
  docker_refused "an init container off the worker's image" "${i}.image = \"busybox@sha256:\" + (\"0\" * 64)"
  docker_refused "another init command" "${i}.command = [\"/bin/sh\", \"-c\", \"true\"]"
  # The API server itself refuses privileged without privilege escalation.
  docker_refused "a privileged init container" "${i}.securityContext |= (.privileged = true | .allowPrivilegeEscalation = true)"
  docker_refused "the workspace in the init container" "${i}.volumeMounts += [{\"name\": \"workspace\", \"mountPath\": \"/workspace\"}]"
  docker_refused "a second init env" "${i}.env += [{\"name\": \"HTTPS_PROXY\", \"value\": \"http://proxy:3128\"}]"
  docker_refused "an init sidecar" "${i}.restartPolicy = \"Always\""
  docker_refused "a third container" ".spec.containers += [${i} | .name = \"extra\"]"
  docker_refused "no docker container" "del(${d})"
  # Without one of its own, the Pod's profile must not stand in for it.
  docker_refused "no seccomp profile on the docker container" "del(${d}.securityContext.seccompProfile)"
  docker_refused "another seccomp profile on the docker container" "${d}.securityContext.seccompProfile.type = \"RuntimeDefault\""
  docker_refused "no seccomp profile on the worker container" "del(${w}.securityContext.seccompProfile)"
  docker_refused "an unconfined worker container" "${w}.securityContext.seccompProfile.type = \"Unconfined\""
}

# pod_security_words: how this API server refuses a privileged worker Pod in a
# namespace Pod Security enforces a level on, which the scheduler's Docker
# check reads (docker-check.ts); and that one it only warns in takes the Pod.
pod_security_words() {
  local level said pod
  pod='{"apiVersion": "v1", "kind": "Pod", "metadata": {"name": "x"}, "spec": {"containers": [{"name": "worker", "image": "worker", "securityContext": {"privileged": true}}]}}'
  for level in baseline restricted warn-only; do
    kubectl create namespace "words-${level}"
    if [ "$level" = warn-only ]; then
      kubectl label namespace "words-${level}" pod-security.kubernetes.io/{warn,audit}=restricted
      kubectl -n "words-${level}" create --dry-run=server -o name -f - <<<"$pod" ||
        fail "a namespace that only warns refuses the privileged Pod"
      continue
    fi
    kubectl label namespace "words-${level}" "pod-security.kubernetes.io/enforce=${level}"
    if said="$(kubectl -n "words-${level}" create --dry-run=server -o name -f - <<<"$pod" 2>&1)"; then
      fail "a namespace enforcing ${level} admits a privileged Pod"
    fi
    echo "${level}: ${said}"
    if ! grep -qF 'violates PodSecurity' <<<"$said" ||
      ! grep -qF 'must not set securityContext.privileged=true' <<<"$said"; then
      fail "Pod Security refuses in other words than the Docker check reads"
    fi
  done
}

# docker_refused <what> <jq filter>, inside docker_rules: the filter's copy of
# its Pod is refused, and by its policy rather than anything else.
docker_refused() {
  if out="$(jq -c "$2" <<<"$pod" | kubectl create --dry-run=server -o name -f - 2>&1)"; then
    fail "a docker Pod with $1 is admitted"
  fi
  grep -qF "ValidatingAdmissionPolicy '${policy}" <<<"$out" ||
    fail "a docker Pod with $1 is refused, but not by ${policy}: ${out}"
  echo "refused: $1"
}

# worker_rules <pod json> [docker]: the worker Pod rules
# (worker-pods-policy.yaml) as the API server runs them, asked with the
# scheduler's account (scheduler_sa) in server dry-runs that start nothing.
# The Pod as the scheduler makes it is admitted; each copy that breaks one rule
# is refused by that rule. Pod Security would answer first for some of them, so
# the namespace enforces no level meanwhile.
worker_rules() {
  local pod ns level out worker='.spec.containers[] | select(.name == "worker")'
  ns="$(jq -r .metadata.namespace <<<"$1")"
  # As it was asked for: without what the cluster added to a running one.
  pod="$(jq -c 'del(.status, .spec.nodeName)
    | .metadata |= {name: "worker-rules", namespace, labels, annotations}' <<<"$1")"
  level="$(kubectl get namespace "$ns" -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}')"
  kubectl label namespace "$ns" pod-security.kubernetes.io/enforce=privileged --overwrite >/dev/null
  out="$(jq -c . <<<"$pod" | kubectl create --as="$scheduler_sa" --dry-run=server -o name -f - 2>&1)" ||
    fail "the worker Pod the scheduler makes is refused in ${ns}: ${out}"
  echo "admitted in ${ns}: the worker Pod as the scheduler makes it"

  local labels='carries the worker labels' alone='has the worker container alone' images='runs a worker image this release lists'
  local host='takes no host network' context='the worker container is unprivileged' account='mounts no default ServiceAccount token'
  local volumes='mounts only PVCs' env='environment is plain values' pull='with images.pullSecrets alone' resources='asks for cpu, memory'
  local calls='runs no lifecycle hook'
  worker_refused "no labels" "$labels" 'del(.metadata.labels)'
  worker_refused "another installation's label" "$labels" '.metadata.labels["werft.installation"] = "another"'
  worker_refused "an image not listed" "$images" "(${worker}).image = \"busybox@sha256:\" + (\"0\" * 64)"
  worker_refused "the host's network" "$host" '.spec.hostNetwork = true'
  worker_refused "the host's processes" "$host" '.spec.hostPID = true'
  worker_refused "the host's IPC" "$host" '.spec.hostIPC = true'
  worker_refused "a host port" "$host" "(${worker}).ports = [{\"containerPort\": 8080, \"hostPort\": 8080}]"
  worker_refused "another ServiceAccount" "$account" '.spec.serviceAccountName = "default" | .spec.serviceAccount = "default"'
  worker_refused "the default token" "$account" '.spec.automountServiceAccountToken = true'
  worker_refused "a hostPath" "$volumes" '.spec.volumes += [{"name": "x", "hostPath": {"path": "/"}}]'
  worker_refused "a Secret volume" "$volumes" '.spec.volumes += [{"name": "x", "secret": {"secretName": "x"}}]'
  worker_refused "a projected Secret" "$volumes" '.spec.volumes += [{"name": "x", "projected": {"sources": [{"secret": {"name": "x"}}]}}]'
  worker_refused "a projected ConfigMap" "$volumes" '.spec.volumes += [{"name": "x", "projected": {"sources": [{"configMap": {"name": "x"}}]}}]'
  worker_refused "a CSI volume that names a Secret" "$volumes" '.spec.volumes += [{"name": "x", "csi": {"driver": "x.test", "nodePublishSecretRef": {"name": "x"}}}]'
  worker_refused "a token for the cluster" "$volumes" \
    'del(.spec.volumes[].projected.sources[]?.serviceAccountToken.audience)'
  worker_refused "env from a Secret" "$env" "(${worker}).env += [{\"name\": \"X\", \"valueFrom\": {\"secretKeyRef\": {\"name\": \"x\", \"key\": \"y\"}}}]"
  worker_refused "env from a ConfigMap" "$env" "(${worker}).env += [{\"name\": \"X\", \"valueFrom\": {\"configMapKeyRef\": {\"name\": \"x\", \"key\": \"y\"}}}]"
  worker_refused "every key of a Secret" "$env" "(${worker}).envFrom = [{\"secretRef\": {\"name\": \"x\"}}]"
  worker_refused "every key of a ConfigMap" "$env" "(${worker}).envFrom = [{\"configMapRef\": {\"name\": \"x\"}}]"
  worker_refused "another pull Secret" "$pull" '.spec.imagePullSecrets += [{"name": "x"}]'
  worker_refused "a device" "$resources" "(${worker}).resources.limits[\"x.test/device\"] = \"1\""
  worker_refused "a lifecycle hook" "$calls" "(${worker}).lifecycle = {\"preStop\": {\"httpGet\": {\"port\": 80}}}"
  worker_refused "a node named" "names no node" '.spec.nodeName = "x"'
  if [ "${2:-}" != docker ]; then
    worker_refused "a ConfigMap volume" "$volumes" '.spec.volumes += [{"name": "x", "configMap": {"name": "x"}}]'
    worker_refused "a second container" "$alone" ".spec.containers += [(${worker}) | .name = \"docker\"]"
    worker_refused "an init container" "$alone" ".spec.initContainers = [(${worker}) | .name = \"first\"]"
    worker_refused "a privileged container" "$context" "(${worker}).securityContext |= (.privileged = true | .allowPrivilegeEscalation = true)"
    worker_refused "a capability" "$context" "(${worker}).securityContext.capabilities.add = [\"NET_RAW\"]"
    worker_refused "a writable root" "$context" "(${worker}).securityContext.readOnlyRootFilesystem = false"
  fi
  [ -n "$level" ] && level="=${level}" || level=-
  kubectl label namespace "$ns" "pod-security.kubernetes.io/enforce${level}" --overwrite >/dev/null
}

# worker_refused <what> <the rule's words> <jq filter>, inside worker_rules:
# the filter's copy of its Pod is refused to the scheduler, by that rule. In a
# docker namespace its own rules may be the ones that answer.
worker_refused() {
  if out="$(jq -c "$3" <<<"$pod" | kubectl create --as="$scheduler_sa" --dry-run=server -o name -f - 2>&1)"; then
    fail "a worker Pod with $1 is admitted in ${ns}"
  fi
  grep -qF "ValidatingAdmissionPolicy '${fullname:?}-" <<<"$out" ||
    fail "a worker Pod with $1 is refused in ${ns}, but not by the chart's rules: ${out}"
  grep -qF -- "$2" <<<"$out" || grep -qF -- "-docker-pods-" <<<"$out" ||
    fail "a worker Pod with $1 is refused in ${ns} by another rule: ${out}"
  echo "refused in ${ns}: $1"
}
