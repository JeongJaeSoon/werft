# shellcheck shell=bash
# Sessions of an agent whose GitHub is on, through an upgrade by the page, the
# rollback and the upgrade after it to a later target. Sourced by upgrade.sh
# after rollback-scene.sh.
#
#   none      no repository at all
#   opened    opened on a repository
#   attached  attached one under way, and no more
#   worked    attached one, made a branch, committed and left files; paused
#   working   the same, left idle instead of paused
#   before    no repository; made on the release, one more turn on the target
#   untouched as attached, and not asked for anything while rolled back
#   kept      no repository; made and saved on the release, not asked on the target
#   resting   as none, left idle instead of paused
#   atonce    as worked; tried again as soon as a new api answers
#   atonceq   as working; the same
#   between   as none, once more
#   gone      its worker went in its first turn, while rolled back
#   gonesaved the same in a later turn, which had asked an allowed address

declare -A gh_sid
gh_names="none opened attached worked working before untouched kept resting atonce atonceq between"
gh_works() { case "$1" in worked | working | atonce | atonceq) return 0 ;; *) return 1 ;; esac; }
gh_at() { date -u +%H:%M:%S.%3N; }

gh_row() {
  rb_sql "select 'admission=' || admission_state::text || ' status=' || status::text || ' restore_failures=' || restore_failure_count::text || ' reason=' || coalesce(left(restore_failure_reason, 160), '-') from sessions where id = '${gh_sid[$1]}'"
}
gh_state() { get "/v1/sessions/${gh_sid[$1]}" | jq -r .admission_state; }
# gh_kept <name>: its checkpoints' rows and objects, and what it may be asked.
gh_kept() {
  local sid="${gh_sid[$1]}"
  echo "$1: rows $(rb_sql "select count(*) || ' ' || coalesce(md5(string_agg(c::text, ';' order by revision)), '-') || ' attached=' || coalesce(string_agg(coalesce(array_to_string(remote_base_attached, ','), 'null'), '/' order by revision), '-') from checkpoints c where session_id = '${sid}'"), objects $(k exec deploy/localstack -- awslocal s3api list-objects-v2 --bucket claude-sessions --prefix "sessions/${sid}/checkpoints/" --query 'length(Contents || `[]`)' --output text </dev/null 2>&1 | tail -n 1 | cut -c1-200)"
  get "/v1/sessions/${sid}" | jq -c '{status, available_actions, start_fresh_available, continues_from_save, attention}' | cut -c1-600
}
gh_retry() {
  post "/v1/sessions/$1/recovery-decisions" "$(jq -nc --argjson r "$(get "/v1/sessions/$1" | jq .revision)" '{expected_revision: $r, reason: "upgraded again", decision: "retry_restore"}')" 2>/dev/null || true
}
# gh_press <name> <when> <wanted>: retry_restore, beside whether it is offered.
gh_press() {
  local offered answer at
  offered="$(get "/v1/sessions/${gh_sid[$1]}" | jq -r 'if (.available_actions | index("retry_restore")) != null then "offered" else "not offered" end')"
  at="$(gh_at)"
  answer="$(gh_retry "${gh_sid[$1]}")"
  echo "PRESS $1, $2, at ${at}, answered $(gh_at): $(cut -c1-420 <<<"$answer")"
  gh_taken="$(jq -r 'if .error then .error.code else "taken" end' <<<"$answer")"
  rb_expect "$2, $1: retry_restore" "${offered}, ${gh_taken}" "$3"
}
# gh_new <name> <steps> [repository]
gh_new() {
  gh_sid[$1]="$(post /v1/sessions "$(jq -nc --arg a "$KIND_AGENT_ID" --arg n "$1" --argjson s "$2" --arg r "${3:-}" \
    '{agent_id: $a, message: ("GATE-SPEC " + ({id: "gh-\($n)", steps: $s, final: "\($n) first answer"} | tojson))}
     + (if $r == "" then {} else {repository_id: $r} end)')" | jq -r .session_id)"
  rb_settle "${gh_sid[$1]}"
  wait_turn "${gh_sid[$1]}" 1
  wait_session "a checkpoint of its turn" '.durability | .last_checkpointed_turn_id != null and .last_checkpointed_turn_id == .last_completed_turn_id' "${gh_sid[$1]}"
}
gh_events() {
  curl -sSN --max-time 6 "http://127.0.0.1:${API_PORT}/v1/sessions/$1/events" -H @"$auth" 2>/dev/null >"$2" || true
}
# shellcheck disable=SC2016
gh_work="$(jq -nc --argjson a "$rb_attach_step" --argjson b "$(rb_bash '{ git switch -c rb-work sample-app/main && echo "attached work" >work.txt && git add work.txt && git commit -qm "attached work" && echo changed >>work.txt && echo loose >loose.txt; } 2>&1; echo "committed=$?"')" '[$a, $a] + $b')"
gh_look() { rb_bash "git log --format=%s -n 1; cat work.txt loose.txt; git branch --show-current; git status --porcelain; git rev-parse HEAD; echo look-${rb_stage}"; }
# gh_looked <name> <events>: its branch, commit, change and new file are there.
gh_looked() {
  local seen head stage="${3:-$rb_stage}"
  seen="$(grep -oE 'attached work\\nattached work\\nchanged\\nloose\\nrb-work\\n( M work\.txt\\n\?\? loose\.txt| A loose\.txt\\n M work\.txt)\\n[0-9a-f]{40}\\nlook-'"${stage}" "$2" | sed -n 1p)"
  if [ -z "$seen" ]; then
    echo "$1: its branch or files are not as it left them: $(grep -oE '.{0,400}look-'"${stage}" "$2" | sed -n '1,3p')"
    return 1
  fi
  head="$(grep -oE '[0-9a-f]{40}' <<<"$seen")"
  [ -e "$work/gh-head-$1" ] || echo "$head" >"$work/gh-head-$1"
  if [ "$head" != "$(cat "$work/gh-head-$1")" ]; then
    echo "$1: its commit is another one now"
    return 1
  fi
  echo "$1: branch rb-work, its first commit, work.txt changed, loose.txt new"
}
# gh_go <name>: resumed when it is paused, then sent a message. Sets gh_end to
# "goes on" when the turn completed with the earlier conversation (and, where
# it worked, its branch and files), else to "stopped".
# gh_after_failed <sid> <events file>: the turn asked last is done, right after
# one that failed: the fake model then follows the script of the failed one,
# put first. What that turn alone said goes into the file.
gh_after_failed() {
  [ "$(rb_sql "select coalesce((select p.status from turns p where p.session_id = t.session_id and p.sequence = t.sequence - 1), '-') || ' ' || t.status from turns t where t.session_id = '$1' order by t.sequence desc limit 1")" = "failed completed" ] || return 1
  rb_sql "select e.payload::text || coalesce(e.neutral::text, '') from events e where e.turn_id = (select id from turns where session_id = '$1' order by sequence desc limit 1)" | sed 's/\\\\/\\/g' >"$2"
}
gh_go() {
  local name="$1" sid="${gh_sid[$1]}" answer status="" steps="[]" state on="" now _
  local events="$work/gh-events-$1"
  gh_end=stopped
  if gh_works "$name"; then steps="$(gh_look)"; fi
  if [ "$(gh_state "$name")" = paused ]; then
    answer="$(post "/v1/sessions/${sid}/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/${sid}" | jq .revision)" '{expected_revision: $r}')" || true)"
    for _ in $(seq 1 120); do
      status="$(get "/v1/receipts/$(jq -r .receipt_id <<<"$answer")" | jq -r .status || true)"
      case "$status" in succeeded | failed) break ;; esac
      sleep 2
    done
    echo "${name}: resume ${status}"
    [ "$status" = succeeded ] || return 0
  fi
  answer="$(post "/v1/sessions/${sid}/messages" "$(jq -nc --argjson s "$steps" --arg f "${name} ${rb_stage}" --arg p "$(printf '%s' "${name} first answer" | base64 | tr -d '\n')" \
    '{message: ("GATE-SPEC " + ({id: ("gh " + $f | gsub(" "; "-")), steps: $s, final: $f, probe: $p} | tojson))}')" || true)"
  echo "${name}: message at $(gh_at) $(cut -c1-300 <<<"$answer")"
  for _ in $(seq 1 180); do
    now="$(pod_image "$sid" 2>/dev/null || true)"
    if [ -n "$now" ] && [ "$now" != "$on" ]; then
      on="$now"
      echo "${name}: at $(gh_at) on ${on##*/}, $([ "${on##*@}" = "${old_workers_digest}" ] && echo "the worker of ${FROM_RELEASE}" || echo "a later worker")"
    fi
    gh_events "$sid" "$events"
    if grep -qF "${name} ${rb_stage} [probe:found]" "$events"; then
      if gh_works "$name" && ! gh_looked "$name" "$events"; then return 0; fi
      gh_end="goes on"
      return 0
    fi
    if gh_after_failed "$sid" "$events.turn" && grep -qE "${name} [a-z]+ \[probe:found\]" "$events.turn"; then
      echo "${name}: answered by the script of the failed request before it"
      if gh_works "$name" && ! gh_looked "$name" "$events.turn" '[a-z]+'; then return 0; fi
      gh_end="goes on"
      return 0
    fi
    state="$(gh_state "$name" || true)"
    if [ "$state" = active ] && [ "$(rb_sql "select status from sessions where id = '${sid}'")" = failed ]; then
      echo "${name}: active and failed at $(gh_at), turns $(rb_turns "$sid")"
      [ "$(rb_sql "select count(*) from turns where session_id = '${sid}' and status in ('queued', 'running')")" != 0 ] || return 0
    fi
    if [ "$state" = recovery_required ]; then
      echo "${name}: stopped at $(gh_at), $(gh_row "$name")"
      return 0
    fi
    sleep 2
  done
}
gh_pause() {
  [ "$(gh_state "$1")" != active ] || rb_pause "${gh_sid[$1]}"
}
gh_drop_worker() {
  local pod
  pod="$(worker_pods "${gh_sid[$1]}")"
  [ -z "$pod" ] || k delete "$pod" --wait
}

# gh_once <name>: each message ran as one turn and was answered once.
gh_once() {
  local line sequence status final asked tools answers calls want=0
  if gh_works "$1"; then want=1; fi
  while IFS='|' read -r sequence status final asked tools answers calls; do
    line="turn ${sequence} '${final}': ${status}, tool calls ${tools}, answers ${answers}, model calls ${calls}"
    if [ "$asked" = f ]; then
      echo "$1, ${line}"
      rb_expect "$1, turn ${sequence}: its end" "$status" completed
      continue
    fi
    [ -n "${gh_answers:-}" ] || gh_answers="$answers"
    echo "$1, ${line}"
    # Pressed before the page's check: a turn may end failed, never half done.
    case "$1 ${status}" in "atonce failed" | "atonceq failed")
      echo "SEEN $1, turn ${sequence}, '${final}': ${status}"
      rb_expect "$1, turn ${sequence}, failed: tool calls, answers" "${tools} ${answers}" "0 none"
      continue ;;
    esac
    rb_expect "$1, turn ${sequence}, '${final}': end, tool calls, answers" "${status} ${tools} ${answers}" "completed ${want} ${gh_answers}"
  done < <(rb_sql "select t.sequence, t.status, substring(t.message from '\"final\":\"([^\"]*)\"'), t.message like '%\"probe\":%',
      (select count(*) from events e where e.turn_id = t.id and e.type = 'tool_use'),
      coalesce((select string_agg(x.type || '=' || x.n, ',' order by x.type) from (select e.type, count(*) as n from events e where e.turn_id = t.id and (e.payload::text || coalesce(e.neutral::text, '')) like '%[probe:found]%' group by e.type) x), 'none'),
      (select count(*) from model_calls m where m.session_id = t.session_id and m.turn_sequence = t.sequence)
    from turns t where t.session_id = '${gh_sid[$1]}' order by t.sequence")
  rb_expect "$1: messages that ran as more than one turn" "$(rb_sql "select count(*) from (select substring(message from '\"final\":\"([^\"]*)\"') as f from turns where session_id = '${gh_sid[$1]}' group by 1 having count(*) > 1) d")" 0
}

# gh_vanish <name>: its running turn is asked to stop and its worker is gone
# before it hears of it.
gh_vanish() {
  local name="$1" sid="${gh_sid[$1]}" request turn pod cid node="${CLUSTER_NAME}-control-plane" _
  for _ in $(seq 1 90); do
    request="$(rb_request "$sid" 2>/dev/null || true)"
    case "$request" in "" | null) ;; *) rb_allow "$sid" "$request" 2>/dev/null || true ;; esac
    turn="$(rb_sql "select t.sequence from turns t where t.session_id = '${sid}' and t.status = 'running' and exists (select 1 from events e where e.turn_id = t.id and e.type = 'tool_use')")"
    [ -z "$turn" ] || break
    sleep 2
  done
  echo "${name}: turn ${turn:-none} runs its command"
  [ -n "$turn" ] || return 0
  sleep 8
  request="$(rb_request "$sid" 2>/dev/null || true)"
  case "$request" in "" | null) ;; *) rb_allow "$sid" "$request" 2>/dev/null || true; sleep 5 ;; esac
  [ "$name" != gonesaved ] || rb_sql "update turns set forward_allowed_at = now() where session_id = '${sid}' and sequence = ${turn}"
  pod="$(worker_pods "$sid")"
  cid="$(k get "$pod" -o jsonpath='{.status.containerStatuses[0].containerID}')"
  cid="${cid#containerd://}"
  docker exec "$node" ctr -n k8s.io tasks pause "$cid"
  post "/v1/sessions/${sid}/interrupt" "$(jq -nc --arg t "$turn" '{target_turn_id: $t}')" | cut -c1-300 || true
  echo
  docker exec "$node" ctr -n k8s.io tasks kill -s SIGKILL "$cid" || true
  docker exec "$node" ctr -n k8s.io tasks resume "$cid" 2>/dev/null || true
  k delete "$pod" --wait --grace-period=1 || true
  for _ in $(seq 1 120); do
    [ "$(gh_state "$name")" != recovery_required ] || break
    sleep 2
  done
  echo "${name}: $(gh_row "$name"), turns $(rb_turns "$sid")"
  gh_kept "$name"
}

# gh_atonce: in the background of the control phase.
gh_atonce() {
  local pod="" name port=$((API_PORT + 5)) goes="" _
  gh_pid=""
  trap '[ -z "$gh_pid" ] || kill "$gh_pid" 2>/dev/null || true' EXIT
  for _ in $(seq 1 3000); do
    pod="$(k get pods -l app.kubernetes.io/component=api -o json | jq -r --arg d "@${WANT_CONTROL_HOST}" \
      '[.items[] | select(.metadata.deletionTimestamp == null and (.spec.containers[0].image | endswith($d)) and ([.status.containerStatuses[]?.ready] | (length > 0 and all)))][0].metadata.name // ""' || true)"
    [ -z "$pod" ] || break
    sleep 0.3
  done
  [ -n "$pod" ] || fail "no new api was ready"
  echo "a new api is ready, seen at $(gh_at), itself since $(k get pod "$pod" -o json | jq -r '.status.conditions[] | select(.type == "Ready") | .lastTransitionTime')"
  gh_forward "$pod" "$port" >"$work/gh-forward.log" 2>&1 &
  gh_pid=$!
  for _ in $(seq 1 100); do
    ! grep -q "Forwarding from" "$work/gh-forward.log" || break
    sleep 0.1
  done
  API_PORT="$port"
  rb_stage=atonce
  gh_press atonce "as soon as a new api answers" "offered, taken"
  gh_press atonceq "as soon as a new api answers" "offered, taken"
  rb_pods
  echo "the scheduler's workers: $(env_of scheduler WORKER_IMAGES | jq -c '[.[].image | sub(".*@"; "") | .[0:19]]')"
  for name in atonce; do
    (
      set -e
      gh_go "$name"
      echo "SEEN tried again as soon as a new api answers, ${name}: ${gh_end}"
    ) &
    goes="${goes} $!"
  done
  for name in $goes; do wait "$name"; done
}
# gh_forward <pod> <port>: to that api, or to any once it is gone.
gh_forward() {
  local pid=""
  trap '[ -z "$pid" ] || kill "$pid" 2>/dev/null || true; exit 0' TERM
  while :; do
    kubectl -n "$NAMESPACE" port-forward --address 127.0.0.1 "$(k get pod "$1" -o name 2>/dev/null || echo "svc/${fullname}-api")" "$2:3000" &
    pid=$!
    wait "$pid" || true
    sleep 1
  done
}

rb_github() {
  local settings name wanted atonce_pid
  old_workers_digest="$(jq -r '.[0].image | sub(".*@"; "")' <<<"$old_workers")"
  rb_docker_watch
  rb_pg "on the installed release"
  step "an agent with GitHub on, on ${FROM_RELEASE}"
  rb_allow "$s1" "$request_before"
  wait_turn "$s1" 1
  pause_session "$s1"
  settings="$(console GET "/v1/agents/${KIND_AGENT_ID}/github")"
  console PUT "/v1/agents/${KIND_AGENT_ID}/github/settings" "$(jq -c '{expected_revision: .settings_revision, settings: {repositories: ["sample-app"], features: {workflows: false, actions: false, checks: false, issues: false, review: false}, actions_allow: []}}' <<<"$settings")"
  for name in before kept; do
    gh_new "$name" '[]'
    gh_pause "$name"
  done
  pass

  step "upgrade by the page"
  rb_version="${VIA_RELEASE#v}"
  rb_docs_prepare
  rb_upgrade ""
  rb_running "after the upgrade" new
  open_api
  pass

  step "its sessions on ${VIA_RELEASE}"
  for name in none between; do
    gh_new "$name" '[]'
    gh_pause "$name"
  done
  gh_new opened '[]' sample-app
  gh_pause opened
  for name in attached untouched; do
    gh_new "$name" "[${rb_attach_step}, ${rb_attach_step}]"
    gh_pause "$name"
  done
  for name in worked atonce; do
    gh_new "$name" "$gh_work"
    gh_pause "$name"
  done
  rb_stage=target
  for name in before none opened attached worked atonce between; do
    gh_go "$name"
    rb_expect "on ${VIA_RELEASE}, ${name}" "$gh_end" "goes on"
    gh_pause "$name"
  done
  # Idle, with no worker: the node has no room for a third.
  gh_new atonceq "$gh_work"
  gh_drop_worker atonceq
  gh_new working "$gh_work"
  gh_new resting '[]'
  for name in $gh_names; do echo "${name} ${gh_sid[$name]}: $(gh_row "$name")"; gh_kept "$name"; done
  pass

  step "rolled back to ${FROM_RELEASE}"
  rb_back "github"
  rb_running "after the rollback" old
  open_api
  # Their workers are the target's and would go on by themselves.
  for name in working resting; do gh_drop_worker "$name"; done
  rb_stage=back
  for name in kept before none between resting opened attached worked atonce working atonceq; do
    case "$name" in kept) wanted="goes on" ;; *) wanted=stopped ;; esac
    gh_go "$name"
    echo "${name}: $(gh_row "$name")"
    rb_expect "on ${FROM_RELEASE}, ${name}" "$gh_end" "$wanted"
    gh_pause "$name"
  done
  k logs "deploy/${fullname}-api" --all-containers --prefix 2>/dev/null | grep -o '"detail":"[^}]*' | cut -c1-330 | sort | uniq -c || true
  pass

  step "two that stop for another reason, on ${FROM_RELEASE}"
  # shellcheck disable=SC2016
  wanted='[{"tool":"Bash","input":{"description":"wait","command":"echo waiting; tail -f /dev/null","timeout":600000}}]'
  gh_sid[gone]="$(post /v1/sessions "$(jq -nc --arg a "$KIND_AGENT_ID" --argjson s "$wanted" '{agent_id: $a, message: ("GATE-SPEC " + ({id: "gh-gone", steps: $s, final: "gone first answer"} | tojson))}')" | jq -r .session_id)"
  gh_vanish gone
  gh_new gonesaved '[]'
  post "/v1/sessions/${gh_sid[gonesaved]}/messages" "$(jq -nc --argjson s "$wanted" '{message: ("GATE-SPEC " + ({id: "gh-gonesaved-2", steps: $s, final: "gonesaved second answer"} | tojson))}')" | cut -c1-300
  echo
  gh_vanish gonesaved
  pass

  step "upgraded again, to the later target"
  gh_later_target
  rb_docs_prepare
  for name in $gh_names; do echo "${name}, before the upgrade: $(gh_row "$name")"; gh_kept "$name"; done
  rb_phase_proxy " again"
  : >"$work/gh-atonce.log"
  (set -e; gh_atonce) >"$work/gh-atonce.log" 2>&1 &
  atonce_pid=$!
  follow_pids="${follow_pids} ${atonce_pid}"
  echo "control phase from $(gh_at)"
  rb_phase_control " again"
  echo "control phase and its rollouts done at $(gh_at)"
  rb_confirm "before the worker phase" no
  echo "worker phase from $(gh_at)"
  rb_phase_workers " again"
  echo "every role on the later target at $(gh_at)"
  rb_confirm "after the worker phase" yes
  echo "the page's check is through at $(gh_at)"
  open_api
  # The page: pressed before the check, a message after it goes on. One is sent
  # at once, one when what was pressed early has come to its end.
  rb_stage=confirmed
  echo "atonceq, before its message: $(gh_row atonceq), turns $(rb_turns "${gh_sid[atonceq]}")"
  gh_go atonceq
  rb_expect "pressed early, a message right after the page's check, atonceq" "$gh_end" "goes on"
  if wait "$atonce_pid"; then wanted=ended; else wanted=failed; fi
  cat "$work/gh-atonce.log"
  rb_expect "the tries as soon as a new api answered" "$wanted" ended
  echo "atonce, before its second message: $(gh_row atonce), turns $(rb_turns "${gh_sid[atonce]}")"
  gh_go atonce
  rb_expect "pressed early, a message after the page's check, atonce" "$gh_end" "goes on"
  for name in atonce atonceq; do gh_pause "$name"; done
  rb_running "after the second upgrade" new
  open_api
  pass

  step "its sessions once every role is there"
  rb_stage=again
  for name in $gh_names; do
    echo "${name}, before it is asked: $(gh_row "$name")"
    if [ "$(gh_state "$name")" = recovery_required ]; then
      gh_kept "$name"
      gh_press "$name" "every role there" "offered, taken"
      if [ "$gh_taken" != taken ]; then
        sleep 5
        echo "${name}: retry_restore a second time answered $(gh_retry "${gh_sid[$name]}" | cut -c1-400)"
      fi
    fi
    gh_go "$name"
    rb_expect "every role there, ${name}" "$gh_end" "goes on"
    rb_expect "every role there, ${name}: its worker" "$(pod_image "${gh_sid[$name]}")" "${image_repo}-worker@${worker_new}"
    gh_pause "$name"
  done
  for name in $gh_names; do echo "${name}: $(gh_row "$name")"; gh_kept "$name"; done
  pass

  step "each message ran once and was answered once"
  gh_answers=""
  gh_once kept
  rb_expect "a plain turn's answer is seen" "$([ "$gh_answers" != none ] && echo yes || echo no)" yes
  for name in $gh_names; do [ "$name" = kept ] || gh_once "$name"; done
  pass

  step "the two that stopped for another reason"
  for name in gone gonesaved; do
    wanted="$(gh_row "$name")"
    echo "${name}: ${wanted}"
    gh_kept "$name"
    if [ "$(gh_state "$name")" != recovery_required ]; then
      echo "NOT SEEN ${name}: it did not stop"
      continue
    fi
    gh_press "$name" "stopped for another reason" "not offered, REQUEST_STALE"
    rb_expect "${name}: as it was" "$(gh_row "$name")" "$wanted"
  done
  rb_pg "every upgrade and rollback"
  rb_expect "postgres ERROR, FATAL, PANIC lines" "$rb_pg_errors" 0
  pass
}
# gh_gap: between the egress proxy's upgrade and the api's: a session's model
# calls, and packages of npm, pip and Maven through the new proxy.
# shellcheck disable=SC2016
gh_gap_work="$(rb_bash 'mkdir -p gap && cd gap && npm init -y >/dev/null; npm install is-odd@3.0.1 >npm.log 2>&1; echo "npm=$?"
pip3 download --no-deps -d wheels six==1.17.0 >pip.log 2>&1; echo "pip=$?"; tail -n 3 npm.log pip.log
echo "maven=$(curl -sS -m 40 -o maven.out -w "%{http_code}" "${MVNW_REPOURL:-http://no-route.invalid}"/org/slf4j/slf4j-api/2.0.16/slf4j-api-2.0.16.pom 2>maven.err)"; head -c 400 maven.out | tr "\n" " "; head -c 300 maven.err')"
gh_gap() {
  local sid agent
  agent="$(console GET /v1/agents | jq -r '[.items[] | select(.slug | endswith("-norepo"))][0].id')"
  sid="$(post /v1/sessions "$(jq -nc --arg a "$agent" --argjson s "$gh_gap_work" --arg f "gap ${1}" '{agent_id: $a, message: ("GATE-SPEC " + ({id: ("gap-" + ($f | gsub(" "; "-"))), steps: $s, final: $f} | tojson))}')" | jq -r .session_id)"
  rb_settle "$sid"
  rb_expect "${1}: a session's model calls, ends" "$(rb_sql "select string_agg(status, ',') from turns where session_id = '${sid}'")" completed
  rb_sql "select e.payload::text || coalesce(e.neutral::text, '') from events e where e.session_id = '${sid}'" >"$work/gh-gap"
  for name in npm pip; do
    rb_expect "${1}: ${name}" "$(grep -oE "${name}=[0-9]+" "$work/gh-gap" | sed -n 1p)" "${name}=0"
  done
  echo "SEEN ${1}: $(grep -oE 'maven=[0-9]{3}.{0,500}' "$work/gh-gap" | sed -n 1p)"
  grep -oE 'npm\.log.{0,500}' "$work/gh-gap" | sed -n 1p
  rb_pause "$sid"
}
# gh_servers_down: the page's commands ahead of the control phase, for an
# installation that went back without its command.
gh_servers_down() {
  local out="$work/gh-down" _
  for _ in $(seq 1 60); do
    rb_expect "the page's servers down" "$(rb_docs_run down "app.kubernetes.io/component in (api,slack,scheduler,reconciler)'   # expect no pods" >"$out" 2>&1 && echo ok || echo failed)" ok
    cat "$out"
    [ -n "$(k get pods -l 'app.kubernetes.io/component in (api,slack,scheduler,reconciler)' -o name)" ] || break
    sleep 5
  done
  rb_expect "Pods of the four servers" "$(k get pods -l 'app.kubernetes.io/component in (api,slack,scheduler,reconciler)' -o name | grep -c . || true)" 0
}
# gh_control_from_none: that control phase, again with the page's flag where
# Helm stops at the replica counts, and the api started by hand where the
# autoscaler is on.
gh_control_from_none() {
  local out="$work/gh-control" auto
  auto="$(jq -r '.api.autoscaling.enabled // false' "$work/release-values.json")"
  gh_servers_down
  if ! rb_docs_run "control phase from none" 'deployed_values()' '-f control-phase.json' >"$out" 2>&1; then
    cut -c1-500 "$out" | tail -n 15
    rb_expect "why the control phase stopped" "$(grep -q 'conflict occurred while applying object' "$out" && echo 'the replica counts' || echo another)" 'the replica counts'
    # The page: the same command with --force-conflicts.
    sed -i 's/--timeout 10m/--timeout 10m --force-conflicts/' "$work/docs/control phase from none.sh"
    cat "$work/docs/control phase from none.sh"
    rb_expect "the control phase with --force-conflicts" "$(cd "$work/docs" && timeout 1500 bash "control phase from none.sh" >"$out" 2>&1 && echo ok || echo failed)" ok
    tail -n 12 "$out" | cut -c1-500
  else
    echo "SEEN the control phase needed no --force-conflicts"
    tail -n 8 "$out" | cut -c1-500
  fi
  k get deploy
  if [ "$auto" = true ]; then
    echo "SEEN replicas of the api once helm was done: $(k get deploy "${fullname}-api" -o jsonpath='{.spec.replicas}')"
    k scale "deploy/${fullname}-api" --replicas=2
  fi
  rb_rollout "control phase from none"
  rb_verdict "control phase from none"
  rb_expect "servers after it" "$(replicas)" "$gh_replicas"
}
# rb_direct: the same sessions with no release in between: the release, the
# target, back without the page's command before it, and the target again.
rb_direct() {
  local settings name wanted other
  replicas() { k get deploy "${fullname}"-{api,slack,scheduler,reconciler} -o json | jq -c '[.items[].spec.replicas]'; }
  gh_replicas="$(replicas)"
  gh_names="none opened attached worked working before untouched kept resting off"
  old_workers_digest="$(jq -r '.[0].image | sub(".*@"; "")' <<<"$old_workers")"
  rb_docker_watch
  rb_pg "on the installed release"
  step "an agent with GitHub on, on ${FROM_RELEASE}"
  rb_allow "$s1" "$request_before"
  wait_turn "$s1" 1
  pause_session "$s1"
  settings="$(console GET "/v1/agents/${KIND_AGENT_ID}/github")"
  console PUT "/v1/agents/${KIND_AGENT_ID}/github/settings" "$(jq -c '{expected_revision: .settings_revision, settings: {repositories: ["sample-app"], features: {workflows: false, actions: false, checks: false, issues: false, review: false}, actions_allow: []}}' <<<"$settings")"
  for name in before kept; do
    gh_new "$name" '[]'
    gh_pause "$name"
  done
  pass

  step "upgrade by the page"
  rb_docs_prepare
  rb_stage=gap
  rb_try "packages and model calls on ${FROM_RELEASE}" gh_gap_before
  rb_phase_proxy
  open_api
  rb_try "packages and model calls between the egress proxy and the api" gh_gap_between
  rb_phase_control
  rb_phase_workers
  rb_running "after the upgrade" new
  rb_since "after the upgrade"
  open_api
  pass

  step "its sessions on the target"
  gh_new none '[]'
  gh_pause none
  gh_new opened '[]' sample-app
  gh_pause opened
  for name in attached untouched; do
    gh_new "$name" "[${rb_attach_step}, ${rb_attach_step}]"
    gh_pause "$name"
  done
  gh_new worked "$gh_work"
  gh_pause worked
  rb_stage=target
  for name in before none opened attached worked; do
    gh_go "$name"
    rb_expect "on the target, ${name}" "$gh_end" "goes on"
    rb_new_worker "on the target, ${name}" "${gh_sid[$name]}"
    gh_pause "$name"
  done
  # Of an agent with GitHub off.
  other="$KIND_AGENT_ID"
  KIND_AGENT_ID="$(console GET /v1/agents | jq -r '[.items[] | select(.slug | endswith("-norepo"))][0].id')"
  console PUT "/v1/agents/${KIND_AGENT_ID}/github/enabled" '{"enabled":false}' >/dev/null
  rb_expect "GitHub of the other agent" "$(console GET "/v1/agents/${KIND_AGENT_ID}/github" | jq .enabled)" false
  gh_new off '[]'
  gh_pause off
  KIND_AGENT_ID="$other"
  gh_new working "$gh_work"
  gh_drop_worker working
  gh_new resting '[]'
  gh_drop_worker resting
  for name in $gh_names; do echo "${name} ${gh_sid[$name]}: $(gh_row "$name")"; gh_kept "$name"; done
  pass

  step "rolled back to ${FROM_RELEASE}"
  rb_back "direct"
  rb_running "after the rollback" old
  rb_expect "scheduler's workers after the rollback" "$(env_of scheduler WORKER_IMAGES)" "$old_workers"
  open_api
  rb_stage=back
  gh_new between '[]'
  for name in kept between off before none resting opened attached worked working; do
    wanted="goes on"
    case "$name" in kept | between) ;; *) [ "$engine_moved" = false ] || wanted=stopped ;; esac
    gh_go "$name"
    echo "${name}: $(gh_row "$name")"
    rb_expect "on ${FROM_RELEASE}, ${name}" "$gh_end" "$wanted"
    [ "$wanted" = stopped ] ||
      rb_expect "on ${FROM_RELEASE}, ${name}: its worker" "$(pod_image "${gh_sid[$name]}")" "$(jq -r '.[0].image' <<<"$old_workers")"
    gh_pause "$name"
  done
  gh_names="${gh_names} between"
  k logs "deploy/${fullname}-api" --all-containers --prefix 2>/dev/null | grep -o '"detail":"[^}]*' | cut -c1-330 | sort | uniq -c || true
  pass

  step "upgraded again"
  rb_docs_prepare
  rb_phase_proxy " again"
  gh_control_from_none
  rb_phase_workers " again"
  rb_since "after the second upgrade"
  rb_running "after the second upgrade" new
  rb_confirm "after the worker phase" yes
  open_api
  rb_stage=again
  for name in $gh_names; do
    echo "${name}, before it is asked: $(gh_row "$name")"
    if [ "$(gh_state "$name")" = recovery_required ]; then
      gh_kept "$name"
      gh_press "$name" "every role there" "offered, taken"
    fi
    gh_go "$name"
    rb_expect "on the target again, ${name}" "$gh_end" "goes on"
    rb_new_worker "on the target again, ${name}" "${gh_sid[$name]}"
    gh_pause "$name"
  done
  pass

  step "each message ran once and was answered once"
  gh_answers=""
  gh_once kept
  rb_expect "a plain turn's answer is seen" "$([ "$gh_answers" != none ] && echo yes || echo no)" yes
  for name in $gh_names; do [ "$name" = kept ] || gh_once "$name"; done
  echo "usage: $(rb_sql "select count(*) || ' calls, ' || coalesce(sum(cost_usd), 0) || ' USD' from provider_usage")"
  rb_health "at the end" pg
  rb_pg "every upgrade and rollback"
  pass
}
gh_gap_before() { gh_gap "on ${FROM_RELEASE}"; }
gh_gap_between() { gh_gap "new proxy, older api"; }
# gh_later_target: what follows upgrades to it.
gh_later_target() {
  rm -rf "$work/target" "$work/untar"
  TARGET_CHART="$LATER_CHART"
  WANT_CHART_SHA256="$LATER_CHART_SHA256"
  WANT_CONTROL_HOST="$LATER_CONTROL_HOST"
  WANT_EGRESS_PROXY="$LATER_EGRESS_PROXY"
  WANT_WORKER="$LATER_WORKER"
  rb_version="$(helm show chart "$TARGET_CHART" | yq -r .version)"
  rb_candidate
}
