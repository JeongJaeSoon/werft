#!/usr/bin/env bash
# The chart's default two replicas of the api and of the egress proxy, on
# kind: the session flow must come out right whichever replica a call lands
# on. The chart installs both Deployments with 2 replicas; this script talks
# to each api Pod by its own port-forward, so the replica is chosen, not left
# to the Service. Then conversation turns on two conversation runtimes, and
# on the chart's default of one, with the runtime of a turn killed.
#
#   1. replicas    two Ready Pods of each Deployment, on two different Pods
#   2. flow        a session created on api A whose first turn asks four
#                  permission questions: api B's stream carries each within
#                  seconds of the worker publishing it (B's own LISTEN/NOTIFY
#                  wakeup, not its 15 s keepalive re-read); pending-requests
#                  on B; the answers sent to A (the first once more to B under
#                  the same Idempotency-Key: the same receipt); turn 1
#                  completes; a message on B runs turn 2, read back on A
#   3. resume      the full event list read on A and the list resumed on B
#                  from a cursor (Last-Event-ID) are the same events, in the
#                  same order, none twice; each turn's frames name one
#                  attempt, the one the turn names
#   4. spread      sessions created in pairs, one on A and one on B, complete
#                  once each (one reported turn, one attempt). Pairs, because
#                  a worker Pod holds a CPU and several GiB while its session
#                  idles. Two creates at once do not race one turn's claim:
#                  that stays out of this test's reach.
#   5. proxy       both egress-proxy Pods answer a worker-labelled Pod
#                  directly, and both served provider routes during step 4
#   6. runtimes    the console counts both conversation runtimes and adds up
#                  the turns they run at once
#   7. one topic   DMs sent to one topic without waiting run one after another,
#                  each model request carrying the answer before it
#   8. killed      a runtime's Pod is force-deleted under a turn: another
#                  runtime answers it, with the answer before it in the
#                  request; and a turn that ends without a decision still gets
#                  its three tries, the killed one not among them
#   9. one runtime the same kill with one runtime: its replacement answers that
#                  DM and one sent while no runtime was up
#  10. node drain  `kubectl drain` evicts a worker whose last turn could not be
#                  saved, with an earlier save and with none: the next message
#                  goes on from that save or starts over, no one is asked, and
#                  the agent is told what it lost
#
#   deploy/kind/replicas.sh        run all of it; delete the cluster and
#                                  registry at the end if this run created them
#   deploy/kind/replicas.sh down   delete them (up.sh down)
#
# Settings, besides up.sh's (REGISTRY_PORT, the CI mirror):
#   CLUSTER_NAME         default werft-replicas
#   KEEP_CLUSTER=1       leave the cluster up for a look afterwards
#   REUSE_CLUSTER=1      run on a cluster of that name that already exists
#                        (refused otherwise; such a cluster is never deleted)
#   SPREAD_SESSIONS      sessions of step 4 (default 8)
#   REPLICAS_PORT_A/_B   local ends of the two api forwards (13081, 13082)
#   PROBE_IMAGE          busybox for the proxy probe, by digest
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
export CLUSTER_NAME="${CLUSTER_NAME:-werft-replicas}"
export KIND_MODEL=fake
export NAMESPACE="${NAMESPACE:-werft}"
export RELEASE="${RELEASE:-werft}"
if ! [[ "$NAMESPACE" =~ ^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$ ]]; then
  echo "NAMESPACE must be a Kubernetes namespace name, not '${NAMESPACE}'" >&2
  exit 1
fi
export STATE_DIR="${STATE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/werft/kind/${CLUSTER_NAME}}"
export KUBECONFIG="${STATE_DIR}/kubeconfig"
PROBE_IMAGE="${PROBE_IMAGE:-busybox@sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662}"
PORT_A="${REPLICAS_PORT_A:-13081}"
PORT_B="${REPLICAS_PORT_B:-13082}"
SPREAD_SESSIONS="${SPREAD_SESSIONS:-8}"
# They go in pairs, one on each replica.
if ! [[ "$SPREAD_SESSIONS" =~ ^[1-9][0-9]*$ ]] || [ $((SPREAD_SESSIONS % 2)) != 0 ]; then
  echo "SPREAD_SESSIONS must be an even number, not '${SPREAD_SESSIONS}'" >&2
  exit 1
fi

if [ "${1:-}" = down ]; then
  exec "$here/up.sh" down
fi

# shellcheck source=lib.sh
. "$here/lib.sh"
kind_suite k8s-replicas
fullname="$(kind_fullname)"
kind_claim_cluster

pids=()
auth="$STATE_DIR/replicas-auth-header"
work="$STATE_DIR/replicas-work"
finish() {
  local status=$?
  local pid
  for pid in ${pids[@]+"${pids[@]}"}; do kill "$pid" 2>/dev/null || true; done
  rm -f "$auth" "$auth.approve"
  if [ "$status" != 0 ] && [ -f "$KUBECONFIG" ]; then
    echo "== k8s-replicas: state after the failure" >&2
    k get deploy,pods -o wide >&2 || true
    for app in scheduler api egress-proxy conversation-runtime; do
      echo "-- logs ${app}" >&2
      k logs "deploy/${fullname}-${app}" --tail=100 --all-containers >&2 || true
    done
    echo "-- logs postgres" >&2
    k logs deploy/postgres --tail=60 >&2 || true
    echo "-- logs migrate" >&2
    k logs "job/${fullname}-migrate" --tail=60 >&2 || true
  fi
  if [ -f "$KUBECONFIG" ]; then
    [ -z "${worker_namespace:-}" ] ||
      kubectl -n "$worker_namespace" delete pod replicas-probe --ignore-not-found --wait=false >/dev/null 2>&1 || true
  fi
  if [ -n "$created" ] && [ "${KEEP_CLUSTER:-}" != 1 ]; then
    "$here/up.sh" down || true
  fi
  exit "$status"
}
trap finish EXIT

step install
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"
rm -rf "${work:?}"
mkdir -p "$work"
# Two runtimes and two workers do not fit a runner-sized node at the runtime's
# default request; its limit, which sets how many turns it runs, stays.
printf 'conversationRuntime:\n  replicas: 2\n  resources:\n    requests:\n      memory: 1Gi\n' >"$work/runtimes.yaml"
EXTRA_VALUES="$work/runtimes.yaml" "$here/up.sh"
echo "kind: $(kind version)"
pass

step replicas
for component in api egress-proxy; do
  ready="$(k get "deploy/${fullname}-${component}" -o jsonpath='{.status.readyReplicas}')"
  want="$(k get "deploy/${fullname}-${component}" -o jsonpath='{.spec.replicas}')"
  echo "${component}: ${ready}/${want} Ready"
  [ "$want" = 2 ] && [ "$ready" = 2 ] || fail "${component} is not at two Ready replicas"
done
# Ready Pods of a component that are not being deleted, one name per line,
# into the array named $1 (bash 3.2 on macOS has no mapfile). up.sh restarts
# the api after importing the settings, so the old ReplicaSet's Pod can still
# be Running while it terminates.
running_pods() {
  local name="$1" component="$2" pod
  eval "${name}=()"
  while IFS= read -r pod; do
    [ -z "$pod" ] || eval "${name}+=(\"\$pod\")"
  done < <(k get pods -l "app.kubernetes.io/component=${component}" -o json |
    jq -r '.items[] | select(.metadata.deletionTimestamp == null)
      | select(any(.status.conditions[]?; .type == "Ready" and .status == "True")) | .metadata.name')
}
running_pods api_pods api
running_pods proxy_pods egress-proxy
[ "${#api_pods[@]}" = 2 ] && [ "${api_pods[0]}" != "${api_pods[1]}" ] || fail "no two distinct api Pods: ${api_pods[*]}"
[ "${#proxy_pods[@]}" = 2 ] && [ "${proxy_pods[0]}" != "${proxy_pods[1]}" ] || fail "no two distinct egress-proxy Pods: ${proxy_pods[*]}"
echo "api A=${api_pods[0]} B=${api_pods[1]}"
echo "egress-proxy ${proxy_pods[0]} ${proxy_pods[1]}"
pass

{ set +x; } 2>/dev/null
umask 077
# shellcheck source=release-key.sh
. "$here/release-key.sh"
forward() {
  local pod="$1" port="$2"
  k port-forward --address 127.0.0.1 "pod/${pod}" "${port}:3000" >"$work/forward-${port}.log" 2>&1 &
  pids+=("$!")
  local pid=$!
  for _ in $(seq 1 30); do
    kill -0 "$pid" 2>/dev/null || fail "port-forward to ${pod} on ${port} exited; set REPLICAS_PORT_A/_B"
    grep -q "Forwarding from" "$work/forward-${port}.log" &&
      curl -s -o /dev/null "http://127.0.0.1:${port}/healthz" && return
    sleep 1
  done
  fail "port-forward to ${pod} never answered"
}
forward "${api_pods[0]}" "$PORT_A"
forward "${api_pods[1]}" "$PORT_B"
# Every session runs an agent release: the first owner releases the checks'
# agent and its key, in a 0600 header file, starts the sessions.
kind_release_key "http://127.0.0.1:${PORT_A}" "$auth" || fail "the checks' agent was not released"
get() { curl -sS --fail-with-body "http://127.0.0.1:$1$2" -H @"$auth"; }
# post <port> <path> <body> [idempotency key]
# An answer goes as the first owner signed in: no key answers it.
post() {
  local header="$auth"
  case "$2" in */answers) header="${auth}.approve" ;; esac
  curl -sS --fail-with-body "http://127.0.0.1:$1$2" -H @"$header" -H 'Content-Type: application/json' \
    -H "Idempotency-Key: ${4:-$(openssl rand -hex 16)}" -d "$3"
}
# Which replica a port reaches, from its own log: asked of the Pod itself.
for port in "$PORT_A" "$PORT_B"; do
  get "$port" /readyz >/dev/null || fail "api on ${port} is not ready"
done

# A turn's status, read on the given port.
turn_status() { get "$1" "/v1/sessions/$2/turns/$3" | jq -r .status; }
wait_turn() {
  local port="$1" sid="$2" turn="$3" want="${4:-completed}" status="" _
  for _ in $(seq 1 300); do
    status="$(turn_status "$port" "$sid" "$turn" 2>/dev/null || true)"
    case "$status" in "$want") return 0 ;; failed | interrupted | cancelled | outcome_unknown) break ;; esac
    sleep 1
  done
  fail "turn ${turn} of ${sid} ended ${status:-nowhere}, not ${want}"
}
# sse <port> <sid> <outfile> <seconds> [last-event-id]: the stream until the
# time is up (it never ends by itself, so curl's own timeout, 28, is normal).
sse() {
  local port="$1" sid="$2" out="$3" secs="$4" last="${5:-}"
  curl -sSN --max-time "$secs" "http://127.0.0.1:${port}/v1/sessions/${sid}/events" -H @"$auth" \
    ${last:+-H "Last-Event-ID: ${last}"} >"$out" 2>/dev/null || [ "$?" = 28 ]
}
event_ids() { sed -n 's/^id: *//p' "$1"; }

step flow
# Frames of an event stream with the time each line arrived, to the
# millisecond (perl is on macOS and on the runner).
sse_stamped() {
  curl -sSN --max-time "$3" "http://127.0.0.1:${1}/v1/sessions/${2}/events" -H @"$auth" 2>/dev/null |
    perl -MTime::HiRes=time -ne 'BEGIN { $| = 1 } printf "%.3f %s", time, $_' >"$4" || true
}
# The attempt ids the frames of one turn carry, one per line, each once.
attempts_of() {
  sed -n 's/^data: //p' "$1" | jq -r --arg t "$2" 'select(.turn_id == $t) | .attempt_id // empty' | sort -u
}
# assert_once <port> <sid> <turn> <sse file>: the turn has exactly one
# attempt, the one its event frames name, and exactly one `result` frame. An
# attempt is a worker's, not a turn's (turn 2 runs under turn 1's), so the
# result count is what shows the same worker running one turn twice.
assert_once() {
  local ids attempts results
  ids="$(attempts_of "$4" "$3")"
  attempts="$(get "$1" "/v1/sessions/$2/turns/$3" | jq -r '.attempts[].attempt_id')"
  [ "$(printf '%s\n' "$attempts" | grep -c .)" = 1 ] && [ "$ids" = "$attempts" ] ||
    fail "turn $3 of $2: the turn lists attempts [$(echo $attempts)], its frames name [$(echo $ids)]"
  results="$(awk '/^event: result$/ { r = 1; next } r && /^data: / { sub(/^data: /, ""); print; r = 0 }' "$4" |
    jq -r --arg t "$3" 'select(.turn_id == $t) | .turn_id' | grep -c . || true)"
  [ "$results" = 1 ] || fail "turn $3 of $2 has ${results} result frames, not one"
  echo "turn $3: one attempt ${attempts}, one result frame"
}

# Four turns' worth of permission questions: each Write step asks, the session
# waits, and the answer goes to the other replica than the one reading.
# A write under .kube/ goes to a person in every mode, auto included.
asks=4
spec="$(jq -nc --argjson n "$asks" '{id: "replicas-flow", final: "replicas flow done",
  steps: [range(0; $n) | {tool: "Write", input: {file_path: (".kube/hello" + tostring + ".txt"), content: "replicas\n"}}]}')"
body="$(jq -nc --arg m "GATE-SPEC ${spec}" --arg r "$KIND_AGENT_ID" '{agent_id: $r, repository_id: "sample-app", message: $m}')"
created_session="$(post "$PORT_A" /v1/sessions "$body")"
sid="$(echo "$created_session" | jq -r .session_id)"
echo "created on A: ${sid} $(echo "$created_session" | jq -c '{turn_id, status}')"
# Read on B from the start. B re-reads on its 15 s keepalive too, so one
# question arriving at once proves little; each of the questions below must
# reach B within a few seconds of when the worker published it, and polling
# alone would manage that for all of them only by chance.
sse_stamped "$PORT_B" "$sid" 240 "$work/flow-b.sse" &
pids+=("$!")
last_request=""
for n in $(seq 1 "$asks"); do
  for _ in $(seq 1 90); do
    [ "$(grep -c ' event: question$' "$work/flow-b.sse" 2>/dev/null || true)" -ge "$n" ] && break
    sleep 1
  done
  [ "$(grep -c ' event: question$' "$work/flow-b.sse" 2>/dev/null || true)" -ge "$n" ] ||
    fail "api B's stream never carried permission question ${n}"
  pending="$(get "$PORT_B" "/v1/sessions/${sid}/pending-requests")"
  echo "question ${n}: $(echo "$pending" | jq -c '.items[] | {kind, tool, turn_id}')"
  [ "$(echo "$pending" | jq '.items | length')" = 1 ] || fail "B does not see exactly one pending request"
  request_id="$(echo "$pending" | jq -r '.items[0].request_id')"
  [ "$request_id" != "$last_request" ] || fail "question ${n} is the request already answered"
  last_request="$request_id"
  [ "$(get "$PORT_A" "/v1/sessions/${sid}" | jq -r .status)" = needs_input ] || fail "A does not say needs_input"
  answer="$(jq -nc --arg r "$request_id" '{request_id: $r, kind: "permission", action: "allow"}')"
  if [ "$n" = 1 ]; then
    # The same Idempotency-Key on the other replica: one answer, one receipt.
    idem="$(openssl rand -hex 16)"
    first="$(post "$PORT_A" "/v1/sessions/${sid}/answers" "$answer" "$idem")"
    second="$(post "$PORT_B" "/v1/sessions/${sid}/answers" "$answer" "$idem")"
    echo "answer on A: $(echo "$first" | jq -c .)  same key on B: $(echo "$second" | jq -c .)"
    receipt="$(echo "$first" | jq -r .receipt_id)"
    [ -n "$receipt" ] && [ "$receipt" != null ] && [ "$receipt" = "$(echo "$second" | jq -r .receipt_id)" ] ||
      fail "the same Idempotency-Key gave another receipt on the other replica"
  else
    post "$PORT_A" "/v1/sessions/${sid}/answers" "$answer" >/dev/null
  fi
done
# Seconds from a question's occurred_at (the worker's clock, on this node's
# clock) to its arrival on B's stream.
latencies="$(awk '$2 == "event:" && $3 == "question" { q = 1; next }
  q && $2 == "data:" { print $1 "\t" substr($0, index($0, "data: ") + 6); q = 0 }' "$work/flow-b.sse" |
  jq -Rr 'split("\t") as $p
    | ($p[1] | fromjson | .occurred_at | capture("^(?<a>[^.Z]+)(\\.(?<f>[0-9]+))?Z$")) as $c
    | (($c.a + "Z" | fromdateiso8601) + (("0." + ($c.f // "0")) | tonumber)) as $t
    | (($p[0] | tonumber) - $t)')"
echo "seconds from occurred_at to arrival on B:" $latencies
[ "$(echo "$latencies" | grep -c .)" = "$asks" ] || fail "B's stream carried $(echo "$latencies" | grep -c .) of ${asks} questions"
echo "$latencies" | jq -e -s 'all(. < 4 and . > -2)' >/dev/null ||
  fail "a question reached B later than the wakeup would take: B did not hear the NOTIFY"
wait_turn "$PORT_B" "$sid" 1
echo "turn 1 completed (read on B)"
usage="$(get "$PORT_A" "/v1/sessions/${sid}/usage")"
echo "$usage" | jq -c '{token_count, reported_turn_count: .cost.reported_turn_count}'
[ "$(echo "$usage" | jq .cost.reported_turn_count)" = 1 ] || fail "turn 1 was reported other than once"
spec2='{"id":"replicas-second","steps":[],"final":"second turn done"}'
sent="$(post "$PORT_B" "/v1/sessions/${sid}/messages" "$(jq -nc --arg m "GATE-SPEC ${spec2}" '{message: $m}')")"
echo "message on B: $(echo "$sent" | jq -c .)"
wait_turn "$PORT_A" "$sid" 2
echo "turn 2 completed (read on A)"
[ "$(get "$PORT_B" "/v1/sessions/${sid}/usage" | jq .cost.reported_turn_count)" = 2 ] || fail "two turns are not two reported turns"
pass

step resume
sse "$PORT_A" "$sid" "$work/full-a.sse" 8
sse "$PORT_B" "$sid" "$work/full-b.sse" 8
event_ids "$work/full-a.sse" >"$work/ids-a"
event_ids "$work/full-b.sse" >"$work/ids-b"
echo "events: A=$(wc -l <"$work/ids-a" | tr -d ' ') B=$(wc -l <"$work/ids-b" | tr -d ' ')"
[ "$(wc -l <"$work/ids-a")" -ge 4 ] || fail "too few events to resume from"
cmp -s "$work/ids-a" "$work/ids-b" || fail "A and B list different events for the same session"
[ -z "$(sort "$work/ids-a" | uniq -d)" ] || fail "an event id appears twice"
# Four approvals and a second turn, and still one attempt per turn.
assert_once "$PORT_B" "$sid" 1 "$work/full-a.sse"
assert_once "$PORT_A" "$sid" 2 "$work/full-b.sse"
cursor="$(sed -n 2p "$work/ids-a")"
sse "$PORT_B" "$sid" "$work/resumed-b.sse" 8 "$cursor"
event_ids "$work/resumed-b.sse" >"$work/ids-resumed"
tail -n +3 "$work/ids-a" >"$work/ids-expected"
echo "cursor ${cursor}: resumed on B $(wc -l <"$work/ids-resumed" | tr -d ' ') events, expected $(wc -l <"$work/ids-expected" | tr -d ' ')"
cmp -s "$work/ids-expected" "$work/ids-resumed" || {
  diff "$work/ids-expected" "$work/ids-resumed" >&2 || true
  fail "resuming on the other replica did not continue after the cursor"
}
pass

step spread
# A worker Pod stays while its session is idle and asks for a CPU and
# several GiB, so a small node holds two or three: the sessions go in pairs,
# one created on each replica, and each pair is terminated before the next.
terminate() {
  local revision
  revision="$(get "$1" "/v1/sessions/$2" | jq .revision)"
  post "$1" "/v1/sessions/$2/terminate" "$(jq -nc --argjson r "$revision" '{expected_revision: $r, reason: "replicas test"}')" >/dev/null
}
terminate "$PORT_A" "$sid"
spec3='{"id":"replicas-spread","steps":[],"final":"spread done"}'
body3="$(jq -nc --arg m "GATE-SPEC ${spec3}" --arg r "$KIND_AGENT_ID" '{agent_id: $r, repository_id: "sample-app", message: $m}')"
for pair in $(seq 1 $((SPREAD_SESSIONS / 2))); do
  on_a="$(post "$PORT_A" /v1/sessions "$body3" | jq -r .session_id)"
  on_b="$(post "$PORT_B" /v1/sessions "$body3" | jq -r .session_id)"
  for entry in "${PORT_A}:${PORT_B}:${on_a}" "${PORT_B}:${PORT_A}:${on_b}"; do
    port="${entry%%:*}"
    rest="${entry#*:}"
    other="${rest%%:*}"
    s="${rest#*:}"
    wait_turn "$other" "$s" 1
    reported="$(get "$port" "/v1/sessions/${s}/usage" | jq .cost.reported_turn_count)"
    printf 'pair %s: created on :%s, completed read on :%s  %s  reported turns %s\n' "$pair" "$port" "$other" "$s" "$reported"
    [ "$reported" = 1 ] || fail "session ${s} reported ${reported} turns"
    sse "$other" "$s" "$work/spread-${s}.sse" 3
    assert_once "$port" "$s" 1 "$work/spread-${s}.sse"
    terminate "$other" "$s"
  done
done
pass

step proxy
installation="$(k get "deploy/${fullname}-scheduler" \
  -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="EXECUTION_INSTALLATION_ID")].value}')"
# Where the proxy admits workers from.
worker_namespace="$(kind_worker_namespace)"
[ -n "$worker_namespace" ] || fail "the scheduler names no worker namespace"
kw() { kubectl -n "$worker_namespace" "$@"; }
kw delete pod replicas-probe --ignore-not-found --wait >/dev/null
kw apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: replicas-probe
  labels: {app.kubernetes.io/part-of: werft, app.kubernetes.io/component: worker, werft.installation: "${installation}"}
spec:
  automountServiceAccountToken: false
  terminationGracePeriodSeconds: 0
  restartPolicy: Never
  securityContext: {runAsNonRoot: true, runAsUser: 65534, runAsGroup: 65534}
  containers:
    - name: probe
      image: ${PROBE_IMAGE}
      command: ["sleep", "300"]
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: {drop: [ALL]}
EOF
kw wait --for=condition=Ready pod/replicas-probe --timeout=120s >/dev/null
for pod in "${proxy_pods[@]}"; do
  ip="$(k get "pod/${pod}" -o jsonpath='{.status.podIP}')"
  # Any HTTP status proves this replica took the connection.
  kw exec replicas-probe -- sh -c "http_proxy=http://${ip}:3128 wget -S -T 5 -O /dev/null http://localstack:4566/ 2>&1 | grep -q 'HTTP/'" ||
    fail "a worker-labelled Pod got no HTTP answer from ${pod} (${ip}:3128)"
  routes="$(k logs "pod/${pod}" | grep -c '"Credential route"' || true)"
  echo "${pod} (${ip}): answered the probe; served ${routes} credential route request(s) since the install"
  [ "$routes" -ge 1 ] || fail "${pod} served no credential route while the sessions ran"
done
pass

step "the console adds up the conversation runtimes"
runtime="deploy/${fullname}-conversation-runtime"
sql() { k exec deploy/postgres -- psql -U postgres -d sessions -v ON_ERROR_STOP=1 -F ' ' -Atc "$1"; }
# runtimes_counted <count>: that many runtimes are Ready, and the console says
# so, and that they run as many turns at once as they say themselves, added up.
runtimes_counted() {
  local config="" own="" seats _
  k rollout status "$runtime" --timeout=300s >/dev/null
  # One killed is counted until it has not asked for 200 seconds.
  for _ in $(seq 1 120); do
    running_pods runtime_pods conversation-runtime
    if [ "${#runtime_pods[@]}" = "$1" ]; then
      seats="$(printf ",'%s'" "${runtime_pods[@]}")"
      own="$(sql "SELECT count(*), coalesce(sum(turns_at_once), 0) FROM conversation_runtime_tokens
        WHERE revoked_at IS NULL AND turns_at_once IS NOT NULL AND seat IN (${seats#,})")"
      config="$(kind_console "$PORT_B" GET /v1/installation-config |
        jq -r '[.. | objects | select(has("conversation_runtimes"))][0] | "\(.conversation_runtimes) \(.conversation_turns_at_once)"')"
      [ "${own%% *}" = "$1" ] && [ "$config" = "$own" ] && break
    fi
    sleep 2
  done
  echo "runtimes ${runtime_pods[*]}: they report '${own}', installation-config says '${config}' (runtimes, turns at once)"
  [ "${own%% *}" = "$1" ] && [ "$config" = "$own" ] || fail "the console does not add up ${1} runtime(s)"
}
runtimes_counted 2
pass

kind_dm_agent "$PORT_A"
# reply_spec <id> <ms the model takes> <n> [<n of the answer before>]: a DM
# whose turn answers `answer-<n>.`, its model requests looking for the answer
# before. The script spells its own answer with an escape, so that an answer
# found in a later request was the agent's and not the script that asked for it.
reply_spec() {
  jq -nc --arg id "$1" --argjson ms "$2" --arg n "$3" --arg before "${4:-}" '
    {id: $id, final: "done", steps: [{delayMs: $ms, tool: "mcp__conversation__reply", input: {body: "@nswer-\($n).", reason: "asked"}}]}
    + (if $before == "" then {} else {probe: ("answer-\($before)." | @base64)} end)
    | "GATE-SPEC " + (tojson | sub("@"; "\\u0061"))'
}
# send_dm <topic, or null for the talk> <body as JSON>: prints the topic.
send_dm() {
  local sent
  sent="$(kind_console "$PORT_A" POST "/v1/agents/${agent}/dm/messages" "$(jq -nc --arg t "$1" --argjson b "$2" --arg key "replicas-$(openssl rand -hex 8)" \
    '{topic_id: (if $t == "null" then null else $t end), client_message_id: $key, body: $b}')")" || return 1
  [ "$(jq -r .not_started <<<"$sent")" = null ] || { echo "a DM started no turn: ${sent}" >&2; return 1; }
  jq -r .topic_id <<<"$sent"
}
# tries_of <topic>: each turn in the order queued: the attempt, the runtime's
# Pod, the turn's state, its decision, and why it ended without one.
tries_of() {
  sql "SELECT q.attempt, coalesce(r.seat, '-'), t.state, coalesce(t.decision, '-'), coalesce(t.end_reason, q.outcome->>'reason', '-')
    FROM conversation_turn_queue q JOIN conversation_turns t ON t.id = q.turn_id
    LEFT JOIN conversation_runtime_tokens r ON r.id = q.runtime_token_id
    WHERE q.topic_id = '$1' ORDER BY q.seq"
}
# wait_replies <topic> <count>: that many turns of the topic replied.
wait_replies() {
  local _
  for _ in $(seq 1 150); do
    [ "$(tries_of "$1" | grep -c ' decided reply ' || true)" -ge "$2" ] && return
    sleep 2
  done
  tries_of "$1" >&2
  fail "topic $1 did not get ${2} answers"
}
# runs_on <topic>: the Pod whose runtime has the topic's turn now.
runs_on() {
  local pod="" _
  for _ in $(seq 1 60); do
    pod="$(sql "SELECT r.seat FROM conversation_turn_queue q JOIN conversation_runtime_tokens r ON r.id = q.runtime_token_id
      WHERE q.topic_id = '$1' AND q.state = 'leased'")"
    [ -z "$pod" ] || break
    sleep 0.5
  done
  printf '%s\n' "$pod"
}
# asked_of <spec id>: its model requests, and whether each held what it was
# probed for.
asked_of() {
  k exec deploy/fake-messages -- bun -e 'console.log(await (await fetch("http://127.0.0.1:4011/requests")).text())' >"$work/requests.json"
  jq -c --arg id "$1" '[.[] | select(.spec_id == $id) | {at, step, probed}]' "$work/requests.json"
}
# carried <spec id> [requests to pass over]: every later model request of it
# held the text it was probed for: of a DM, the answer before it.
carried() {
  local id="$1" asked
  asked="$(asked_of "$id" | jq -c --argjson over "${2:-0}" '.[$over:]')"
  echo "model requests of ${id}, and whether each held it: ${asked}"
  jq -e 'length > 0 and all(.probed == true)' <<<"$asked" >/dev/null ||
    fail "a model request of ${id} went without the text it was probed for"
}

step "the turns of one topic run one at a time"
topic="$(send_dm null "$(reply_spec topic-1 2000 1)")" || fail "the first DM was not taken"
for n in 2 3 4 5 6; do
  send_dm "$topic" "$(reply_spec "topic-${n}" 2000 "$n" $((n - 1)))" >/dev/null || fail "DM ${n} was not taken"
done
wait_replies "$topic" 6
tries_of "$topic"
[ "$(tries_of "$topic" | grep -c .)" = 6 ] || fail "six DMs took other than six turns"
# When the runtimes themselves started and ended each turn, from both logs.
# The end is logged before it is reported, so it may still be on its way here.
sleep 2
for pod in "${runtime_pods[@]}"; do
  k logs "pod/${pod}" | grep -F "$topic" | jq -c --arg pod "$pod" \
    'select(.event == "conversation_turn.started" or .event == "conversation_turn.ended") | {pod: $pod, turn_id: .conversation_turn_id, event, timestamp}' || true
done >"$work/topic-turns.jsonl"
jq -sc 'group_by(.turn_id) | map({pod: .[0].pod, turn: .[0].turn_id,
    from: (map(select(.event | endswith("started")))[0].timestamp), to: (map(select(.event | endswith("ended")))[0].timestamp)})
  | sort_by(.from)' "$work/topic-turns.jsonl" >"$work/topic-turns.json"
jq -r '.[] | "\(.from) to \(.to) on \(.pod)"' "$work/topic-turns.json"
jq -e 'length == 6 and all(.[]; .from != null and .to != null)
  and ([.[:-1], .[1:]] | transpose | all(.[0].to <= .[1].from))' "$work/topic-turns.json" >/dev/null ||
  fail "two turns of one topic ran at once"
for id in topic-2 topic-3 topic-4 topic-5 topic-6; do carried "$id"; done
pass

# kill_runtime <pod>: gone at once, as a lost node takes it.
kill_runtime() {
  k delete "pod/$1" --force --grace-period=0 2>/dev/null
  echo "$(date -u +%H:%M:%S) killed $1"
}
# answered_elsewhere <topic> <pod>: its newest turns are one lost with that
# Pod's runtime, then a reply from another's.
answered_elsewhere() {
  tries_of "$1" | tail -n 2 | awk -v pod="$2" '
    NR == 1 { lost = $1 == 1 && $2 == pod && $5 == "lease_expired" }
    NR == 2 { won = $1 == 2 && $2 != pod && $2 != "-" && $4 == "reply" }
    END { exit !(lost && won) }' ||
    fail "the DM was not lost with ${2} and then answered by another runtime at its second try"
}

step "a mention is answered though the runtime running it is killed"
send_dm "$topic" "$(reply_spec killed 30000 7 6)" >/dev/null || fail "the DM was not taken"
victim="$(runs_on "$topic")"
[ -n "$victim" ] || fail "no runtime took the DM"
# A turn that ends without a decision, on the same runtime: either may take
# it, so new topics are opened until one lands there.
silent=""
for n in 1 2 3 4 5 6 7 8; do
  other="$(send_dm "$(kind_dm_thread)" "$(jq -nc --arg id "silent-${n}" '"GATE-SPEC " + ({id: $id, steps: [], final: "nothing decided", finalDelayMs: 8000} | tojson)')")" ||
    fail "a DM was not taken"
  [ "$(runs_on "$other")" != "$victim" ] || { silent="$other"; break; }
done
[ -n "$silent" ] || fail "${victim} took none of eight more DMs"
kill_runtime "$victim"
wait_replies "$topic" 7
echo "$(date -u +%H:%M:%S) answered"
tries_of "$topic" | tail -n 2
answered_elsewhere "$topic" "$victim"
# It is given up after three tries of its own, so the lost one was not counted.
for _ in $(seq 1 120); do
  [ "$(tries_of "$silent" | grep -c ' gave_up_after_retries$' || true)" = 0 ] || break
  sleep 2
done
echo "tries of a DM the model decides nothing on, its first lost with the runtime:"
tries_of "$silent"
[ "$(tries_of "$silent" | awk '{ print $1, $5 }' | tr '\n' ';')" = '1 lease_expired;2 completed_no_decision;3 completed_no_decision;4 gave_up_after_retries;' ] ||
  fail "the try lost with its runtime was counted, or the three after it did not run"
send_dm "$topic" "$(reply_spec after-kill 0 8 7)" >/dev/null || fail "the DM was not taken"
wait_replies "$topic" 8
for id in killed after-kill; do carried "$id"; done
pass

step "with one runtime, the mention is answered once it is back"
k scale "$runtime" --replicas=1 >/dev/null
runtimes_counted 1
victim="${runtime_pods[0]}"
send_dm "$topic" "$(reply_spec killed-alone 30000 9 8)" >/dev/null || fail "the DM was not taken"
[ "$(runs_on "$topic")" = "$victim" ] || fail "the one runtime did not take the DM"
kill_runtime "$victim"
meanwhile="$(send_dm "$(kind_dm_thread)" "$(reply_spec meanwhile 0 10)")" || fail "a DM sent with no runtime up was not taken"
wait_replies "$topic" 9
echo "$(date -u +%H:%M:%S) answered"
tries_of "$topic" | tail -n 2
answered_elsewhere "$topic" "$victim"
wait_replies "$meanwhile" 1
echo "a DM sent with no runtime up:"
tries_of "$meanwhile"
runtimes_counted 1
carried killed-alone
pass

step "a node drain gives up what could not be saved, and asks no one"
# left_off <session>: its admission, the last turn its worker went without, why
# that worker went and whether there is a save to go on from.
left_off() {
  sql "SELECT s.admission_state, coalesce(s.unsaved_turn_sequence, 0), e.payload->>'left_for', e.payload->>'saved_at' IS NOT NULL
    FROM sessions s JOIN events e ON e.session_id = s.id AND e.payload->>'subtype' = 'unsaved_work_dropped'
    WHERE s.id = '$1' AND s.execution_id IS NULL"
}
# drained <t or f: whether it has a save> <what the next turn's agent is told>
drained() {
  local saved="$1" told="$2" turn=1 sid node cause="" left="" nested before _
  # A repository made inside the workspace is what no checkpoint takes. The
  # next turn is handed this message as something the agent lost, and the fake
  # model plays the first spec of a prompt: so this one carries the probe.
  nested="$(jq -nc --arg id "drain-nested-${saved}" --arg told "$told" \
    '{id: $id, final: "nested", probe: ($told | @base64), steps: [{tool: "Bash", input: {description: "make a repository", command: "git init -q nested && touch nested/file"}}]}')"
  if [ "$saved" = t ]; then
    sid="$(post "$PORT_A" /v1/sessions "$(jq -nc --arg r "$KIND_AGENT_ID" \
      '{agent_id: $r, repository_id: "sample-app", message: "GATE-SPEC {\"id\":\"drain-saved\",\"steps\":[],\"final\":\"saved\"}"}')" | jq -r .session_id)"
    wait_turn "$PORT_A" "$sid" 1
    turn=2
    post "$PORT_A" "/v1/sessions/${sid}/messages" "$(jq -nc --arg m "GATE-SPEC ${nested}" '{message: $m}')" >/dev/null
  else
    sid="$(post "$PORT_A" /v1/sessions "$(jq -nc --arg m "GATE-SPEC ${nested}" --arg r "$KIND_AGENT_ID" \
      '{agent_id: $r, repository_id: "sample-app", message: $m}')" | jq -r .session_id)"
  fi
  wait_turn "$PORT_A" "$sid" "$turn"
  for _ in $(seq 1 60); do
    cause="$(sql "SELECT checkpoint_pending_cause->>'kind' FROM sessions WHERE id = '${sid}'")"
    [ "$cause" != nested_repository ] || break
    sleep 1
  done
  [ "$cause" = nested_repository ] || fail "turn ${turn} of ${sid} was not kept from being saved: '${cause}'"
  node="$(kw get pods -l "werft.session-id=${sid}" -o jsonpath='{.items[0].spec.nodeName}')"
  # The one node runs the platform too: only the session's Pod is evicted.
  kubectl drain "$node" --force --ignore-daemonsets --delete-emptydir-data \
    --pod-selector="werft.session-id=${sid}" --timeout=300s
  kubectl uncordon "$node" >/dev/null
  for _ in $(seq 1 60); do
    left="$(left_off "$sid")"
    [ -z "$left" ] || break
    sleep 1
  done
  echo "${sid}, drained after turn ${turn}: ${left}"
  [ "$left" = "active ${turn} server_stopped ${saved}" ] || fail "the drained session does not go on by itself"
  before="$(asked_of "drain-nested-${saved}" | jq length)"
  post "$PORT_A" "/v1/sessions/${sid}/messages" '{"message": "go on"}' >/dev/null
  wait_turn "$PORT_A" "$sid" $((turn + 1))
  carried "drain-nested-${saved}" "$before"
  terminate "$PORT_A" "$sid"
}
drained t "are back as they were at that save"
drained f "could not be saved: the conversation starts over"
pass

echo
echo "k8s-replicas: every step passed"
