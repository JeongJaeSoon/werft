# shellcheck shell=bash
# shellcheck disable=SC2154 # the variables of upgrade.sh, which sources this
# A rehearsal inside upgrade.sh's FROM_RELEASE run: sessions cross the upgrade,
# a helm rollback to the release, and the upgrade page's own commands back to
# this checkout. The database stays on the newer schema.
#
#   rb_docker, rb_attached   scenes of their own, in place of the rest
#   rb_before   on the release: two refused upgrades, then A1 (waits for an
#               approval), A2 and T2 (paused)
#   rb_main     after upgrade.sh's upgrade checks: B1, B2, T2 and T5 on this
#               checkout, the rollback, C1 and C2 after it, the upgrade again
#   rb_summary  after upgrade.sh's own rollback step: fails on any problem
#
# One failing check does not stop the scene: they are listed at the end.

rb_problems=()
rb_problem() { rb_problems+=("$1"); echo "$1" >>"$work/rb-problems"; echo "PROBLEM $1"; }
# rb_expect <name> <seen> <wanted>
rb_expect() {
  echo "CHECK $1: $2 ($3)"
  [ "$2" = "$3" ] || rb_problem "$1: '$2', not '$3'"
}
# rb_try <what> <function>: in a subshell, so that a fail in it ends only it.
rb_try() {
  local rc
  echo "-- $1"
  set +e
  (set -e; "$2")
  rc=$?
  set -e
  rb_expect "$1" "exit ${rc}" "exit 0"
}

rb_sql() { k exec deploy/postgres -- psql -U postgres -d sessions -Atc "$1" </dev/null; }
rb_migration_count() { rb_sql 'select count(*) from drizzle.__drizzle_migrations'; }
# rb_pg <when>: the stand-in database: its Pod, restarts, start, and the errors
# it logged since the last call, counted with their numbers and ids taken out.
rb_pg() {
  local pod now state
  pod="$(k get pods -l app=postgres -o json)"
  state="$(jq -r '[.items[] | "\(.metadata.name) phase=\(.status.phase) restarts=\([.status.containerStatuses[]?.restartCount] | add) last=\([.status.containerStatuses[]?.lastState] | tojson)"] | join("; ")' <<<"$pod")"
  now="$(jq -r '[.items[].metadata.name] | join(",")' <<<"$pod") $(rb_sql 'select pg_postmaster_start_time()' || echo unreachable)"
  echo "postgres $1: ${state}, up since ${now#* }, $(rb_sql "select count(*) || ' of ' || current_setting('max_connections') || ' connections, ' || pg_size_pretty(pg_database_size('sessions')) from pg_stat_activity" || true)"
  [ -n "${rb_pg_first:-}" ] || rb_pg_first="$now"
  [ "$now" = "$rb_pg_first" ] || rb_problem "$1: postgres was restarted or replaced: '${now}', first '${rb_pg_first}'"
  sleep 2
  local lines
  lines="$(wc -l <"$work/postgres-follow.log" | tr -d ' ')"
  tail -n "+$((${rb_pg_seen:-0} + 1))" "$work/postgres-follow.log" >"$work/rb-pg.log"
  rb_pg_seen="$lines"
  echo "postgres log: ${lines} lines, $(wc -c <"$work/postgres-follow.log" | tr -d ' ') bytes, follower $(grep -c 'database system is ready' "$work/postgres-follow.log" || true) starts"
  rb_pg_errors="$(grep -cE '(ERROR|FATAL|PANIC):  ' "$work/rb-pg.log" || true)"
  echo "postgres errors up to $1: ${rb_pg_errors}"
  grep -oE '(ERROR|FATAL|PANIC):  .*' "$work/rb-pg.log" |
    sed -E 's/[0-9a-f]{8}-[0-9a-f-]{27}/<id>/g; s/[0-9]+/N/g' | cut -c1-240 | sort | uniq -c | sort -rn | head -n 25 || true
  grep -E 'terminated by signal|reinitializ|database system (is|was)|deadlock' "$work/rb-pg.log" | cut -c1-240 | head -n 15 || true
}
rb_turns() { get "/v1/sessions/$1/turns" | jq -c '[(.items // .turns // [])[] | {turn: (.turn_id // .id), status, end_reason}]'; }
rb_status() { get "/v1/sessions/$1" | jq -c '{status, admission_state, checkpoint: .durability.checkpoint_revision}'; }
rb_pause() {
  local paused _
  paused="$(post "/v1/sessions/$1/pause" "$(jq -nc --argjson r "$(get "/v1/sessions/$1" | jq .revision)" '{expected_revision: $r, reason: "rollback scene"}')")"
  settle_receipt "$(jq -r .receipt_id <<<"$paused")" pause
  wait_session "paused" '.admission_state == "paused"' "$1"
  for _ in $(seq 1 90); do
    [ -n "$(worker_pods "$1")" ] || return 0
    sleep 2
  done
  fail "$1 is paused and still has a worker Pod"
}
# rb_resume <sid> <checkpoint revision it paused at>
rb_resume() {
  local resumed restored
  resumed="$(post "/v1/sessions/$1/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/$1" | jq .revision)" '{expected_revision: $r}')")"
  settle_receipt "$(jq -r .receipt_id <<<"$resumed")" resume
  wait_session "active" '.admission_state == "active"' "$1"
  restored="$(get "/v1/receipts/$(jq -r .receipt_id <<<"$resumed")" | jq '.result.checkpoint_revision')"
  [ "$restored" = "$2" ] || fail "$1 resumed from revision ${restored}, not $2"
}
rb_checkpoint() { get "/v1/sessions/$1" | jq '.durability.checkpoint_revision'; }
# rb_next <sid> <turn> <final> <text of an earlier turn>: the turn completes,
# and what the model was sent holds the earlier text (the fake's probe).
# A fifth argument gives the turn its steps.
rb_next() {
  local stream="$work/rb-$1.sse" turn="$2" sent
  sent="$(post "/v1/sessions/$1/messages" "$(jq -nc --argjson s "${5:-[]}" --arg f "$3" --arg p "$(printf '%s' "$4" | base64 | tr -d '\n')" \
    '{message: ("GATE-SPEC " + ({id: ($f | gsub(" "; "-")), steps: $s, final: $f, probe: $p} | tojson))}')")"
  # After a cut turn the number of the next one is the server's to say.
  [ "$turn" != next ] || turn="$(jq -r .turn_id <<<"$sent")"
  wait_turn "$1" "$turn"
  curl -sSN --max-time 6 "http://127.0.0.1:${API_PORT}/v1/sessions/$1/events" -H @"$auth" 2>/dev/null >"$stream" || true
  grep -qF "$3 [probe:found]" "$stream" || fail "turn ${turn} of $1 did not carry the earlier turn"
  if grep -oE 'checkpoint_restore_failed|checkpoint_restore_fallback|checkpoint_objects_lost|context_gap_detected' "$stream" | sort | uniq -c; then
    [ "$2" = next ] || fail "$1 reported a restore failure"
  fi
  echo "turn ${turn} of $1 completed with the earlier conversation, on $(pod_image "$1")"
}
# rb_file <sid> <name> <line>: the file in the workspace of its running worker.
rb_file() {
  local held
  held="$(k exec "$(worker_pods "$1" | head -n 1)" -- sh -c "find / -path /proc -prune -o -path '*/.kube/$2' -print 2>/dev/null | head -n 1 | xargs cat" </dev/null || true)"
  [ "$held" = "$3" ] || fail "$1 holds '${held}' in $2, not '$3'"
  echo "$1 still holds $2 on $(pod_image "$1")"
}
# rb_settle <sid>: what it asks is allowed, until no turn of it is left to run.
rb_settle() {
  local _ request turns=""
  for _ in $(seq 1 240); do
    request="$(rb_request "$1" 2>/dev/null || true)"
    case "$request" in "" | null) ;; *) rb_allow "$1" "$request" 2>/dev/null || true ;; esac
    turns="$(rb_turns "$1" 2>/dev/null || true)"
    if jq -e 'length > 0 and all(.[]; .status | IN("completed", "failed", "interrupted", "cancelled", "outcome_unknown"))' <<<"$turns" >/dev/null 2>&1; then
      echo "$1 $(rb_status "$1"), turns ${turns}"
      return 0
    fi
    sleep 3
  done
  fail "$1 did not settle: $(rb_status "$1"), turns ${turns}"
}
rb_marks() { local sid; for sid in "$@"; do event_ids "$sid" >"$work/ids-rb-${sid}"; done; }
rb_request() { get "/v1/sessions/$1/pending-requests" | jq -r '.items[0].request_id'; }
rb_allow() { post "/v1/sessions/$1/answers" "$(jq -nc --arg r "$2" '{request_id: $r, kind: "permission", action: "allow"}')" >/dev/null; }
rb_components="api slack scheduler reconciler conversation-runtime egress-proxy"
rb_pods() {
  k get pods -l "app.kubernetes.io/component in (${rb_components// /,})" -o json |
    jq -r '.items[] | "\(.metadata.labels["app.kubernetes.io/component"]) \(.metadata.name) \(.spec.containers[0].image | sub(".*/"; "") | .[0:48]) ready=\([.status.containerStatuses[]?.ready] | all) restarts=\([.status.containerStatuses[]?.restartCount] | add) \(if .metadata.deletionTimestamp then "terminating" else "" end)"' | sort
}
rb_rollout() {
  local component
  for component in $rb_components; do
    k rollout status "deploy/${fullname}-${component}" --timeout=600s || rb_problem "$1: ${component} did not roll out"
  done
}
rb_unhealthy() {
  k get pods -l "app.kubernetes.io/component in (${rb_components// /,})" -o json |
    jq '[.items[] | select(.metadata.deletionTimestamp == null) | .status.containerStatuses[]? | select((.ready | not) or .restartCount > 0)] | length'
}
# rb_health <when> [judge]: every role ready and never restarted, passes going
# on, what the Pods warned of, counted by event; with judge, no error line in
# them nor in the database.
rb_health() {
  local pod name component status passes later errors
  echo "Pods $1:"
  rb_pods
  rb_expect "$1: Pods not ready or restarted" "$(rb_unhealthy)" 0
  for component in slack scheduler reconciler; do
    passes="$(k exec "deploy/${fullname}-${component}" -- cat "/tmp/${component}-status.json" | jq .passes || true)"
    sleep 25
    status="$(k exec "deploy/${fullname}-${component}" -- cat "/tmp/${component}-status.json" || true)"
    later="$(jq .passes <<<"$status")"
    echo "${component}: passes ${passes} then ${later}, $(jq -c '{consecutiveFailures, lastFailureReason, lastDegradedAt}' <<<"$status")"
    rb_expect "$1: ${component} passes go on" "$([ "${later:-0}" -gt "${passes:-0}" ] && echo yes || echo no)" yes
    rb_expect "$1: ${component} consecutive failures" "$(jq .consecutiveFailures <<<"$status")" 0
  done
  echo "warnings and errors $1:"
  for pod in $(k get pods -l "app.kubernetes.io/component in (${rb_components// /,})" -o name); do
    name="${pod#pod/}"
    k logs "$pod" --all-containers >"$work/pod-rb-${1// /-}-${name}.log" 2>/dev/null || true
    jq -rR --arg p "$name" 'fromjson? | select(.level == "warn" or .level == "error") | "\($p) \(.level) \(.event // .message // .msg)"' \
      "$work/pod-rb-${1// /-}-${name}.log" | sort | uniq -c
  done
  rb_pg "$1"
  cat "$work"/pod-rb-"${1// /-}"-*.log | jq -cR --argjson since "${3:-0}" 'fromjson? | select(.level == "error")
      | select(((.timestamp // "") | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch $since) >= $since)' >"$work/rb-errors" || true
  echo "$1: $(cat "$work"/pod-rb-"${1// /-}"-*.log | jq -cR 'fromjson? | select(.level == "error")' | grep -c . || true) error lines in all, $(grep -c . "$work/rb-errors" || true) since the api was back"
  cut -c1-600 "$work/rb-errors" | head -n 25 || true
  errors="$(grep -c . "$work/rb-errors" || true)"
  if [ -n "${2:-}" ]; then
    [ "$2" != judge ] || rb_expect "$1: error lines of the roles" "$errors" 0
    rb_expect "$1: postgres ERROR, FATAL, PANIC lines" "$rb_pg_errors" 0
  else
    echo "$1: ${errors} error lines of the roles, ${rb_pg_errors} of postgres (not judged)"
  fi
}

# The upgrade page's own commands, run from its text.
rb_docs_page() { echo "$root/apps/docs/content/docs/run-server/self-hosting/upgrade-kubernetes.mdx"; }
# rb_block <text>: the first bash block of the page or of the release's notes
# that holds it.
rb_block() {
  RB_MARK="$1" awk '
    /^```bash$/ { inb = 1; buf = ""; next }
    inb && /^```$/ { inb = 0; if (index(buf, ENVIRON["RB_MARK"])) { printf "%s", buf; found = 1; exit } next }
    inb { buf = buf $0 "\n" }
    END { if (!found) exit 1 }' $(rb_docs_page)
}
# rb_docs_prepare [values.json]: the target's chart, and the installation's
# values as they are, with those of the file over them.
rb_docs_prepare() {
  rm -rf "$work/docs"
  mkdir -p "$work/docs"
  cp -R "$work/target" "$work/docs/package"
  if [ -n "${1:-}" ]; then
    jq -s '.[0] * .[1]' "$work/release-values.json" "$1" >"$work/docs/values-kind.yaml"
  else
    cp "$work/release-values.json" "$work/docs/values-kind.yaml"
  fi
}
# rb_docs_run <name> <mark>...: those blocks in one shell, the published chart
# and the placeholders replaced.
rb_docs_run() {
  local name="$1" mark
  shift
  {
    echo 'set -eo pipefail'
    for mark in "$@"; do rb_block "$mark" || { echo "no block of the page holds ${mark}" >&2; return 1; }; done
  } |
    sed \
      -e "s#^VERSION=<new-version>#VERSION=${rb_version:-0.11.0}#" \
      -e 's#"<DATABASE_URL>"#"$DATABASE_URL"#' \
      -e 's#helm pull oci://ghcr.io/jeongjaesoon/werft --version "$VERSION" --untar --untardir target-chart#{ mkdir -p target-chart \&\& cp -R package target-chart/werft; }#' \
      -e 's#oci://ghcr.io/jeongjaesoon/werft --version "$VERSION"#target-chart/werft#g' \
      -e 's#values-<installation>.yaml#values-kind.yaml#g' \
      -e "s#<revision>#${rb_revision:-0}#g" >"$work/docs/${name}.sh" || return 1
  echo "--- the page's commands (${name})"
  cat "$work/docs/${name}.sh"
  echo "---"
  # The time of each line; the status is the script's.
  (cd "$work/docs" && timeout 2700 bash "${name}.sh" 2>&1 | while IFS= read -r line; do echo "$(date -u +%T) ${line}"; done)
}
# rb_phase <name> <mark>...: one helm upgrade of the page, every rollout done,
# and what its hook said.
rb_phase() {
  local name="$1"
  shift
  rb_expect "the page's commands, ${name}" "$(rb_docs_run "$name" 'deployed_values()' "$@" >&2 && echo ok || echo failed)" ok
  rb_rollout "$name"
  rb_verdict "$name"
}
rb_phase_proxy() { rb_phase "proxy phase${1:-}" '> proxy-phase.json'; }
rb_phase_control() { rb_phase "control phase${1:-}" '-f control-phase.json'; }
rb_phase_workers() { rb_phase "worker phase${1:-}" 'next_workers final > workers.json'; }
rb_upgrade() { rb_phase_proxy "$1"; rb_phase_control "$1"; rb_phase_workers "$1"; }
# rb_confirm <when> <yes|no>: the page's way to see that the servers and the
# worker are all the new release's, run as written, and whether they say so.
# rb_since <when>: the page's way to see that the Job wrote the time, run as
# written but for its second command, which is for a Job that did not.
rb_since() {
  local out="$work/rb-since"
  rb_expect "the page's look at the cut-turn Job, $1" "$({ rb_block 'logs job/werft-cut-turn-retry-since' | sed -n 1p; } >"$work/rb-since.sh" && bash "$work/rb-since.sh" >"$out" 2>&1 && echo ok || echo failed)" ok
  cat "$work/rb-since.sh"
  cut -c1-600 "$out"
  rb_expect "$1: the Job says it could not write" "$(grep -c 'Cut-off turns are not run again by themselves yet' "$out" || true)" 0
  rb_expect "$1: the Job wrote all three times" "$(jq -rR 'fromjson? | select(has("cut_turn_retry_since")) | [.cut_turn_retry_since, .post_authors_since, .github_mentions_since] | all(. != null)' "$out" | tail -n 1)" true
}
rb_confirm() {
  local out="$work/rb-confirm" d digest seen
  rb_expect "the page's check of the servers and the worker, $1" "$(rb_docs_run "confirm $1" 'kubectl -n werft get deploy -o wide' >"$out" 2>&1 && echo ok || echo failed)" ok
  cat "$out"
  sed -i '1,/^---$/d' "$out"
  for d in api reconciler scheduler egress-proxy; do
    digest="$WANT_CONTROL_HOST"
    [ "$d" != egress-proxy ] || digest="$WANT_EGRESS_PROXY"
    seen="$(grep -E " werft-${d} " "$out" | grep -c "@${digest}" || true)"
    rb_expect "$1, IMAGES of ${d} is the new release's" "$seen" 1
  done
  rb_expect "$1, WORKER_IMAGE(S) lines" "$(grep -cE ' WORKER_IMAGES?=' "$out" || true)" 1
  rb_expect "$1, WORKER_IMAGES holds the new worker" "$(grep -E ' WORKER_IMAGES?=' "$out" | grep -q "$WANT_WORKER" && echo yes || echo no)" "$2"
}
# rb_page_revision: the page's rule for the revision to go back to.
rb_page_revision() {
  rb_revision="$(helm history "$RELEASE" --namespace "$NAMESPACE" -o json |
    jq --arg v "$FROM_RELEASE" '[.[] | select(.app_version == $v and .status == "superseded")] | last.revision')"
  rb_expect "the page's rule picks a revision" "$([ "$rb_revision" != null ] && echo yes || echo no)" yes
  [ "$rb_revision" != null ] || fail "no revision to go back to"
}
# rb_back <when>: the page's rollback.
rb_back() {
  rb_page_revision
  rb_expect "the page's rollback, $1" "$(rb_docs_run "rollback $1" 'rollback werft <revision>' >&2 && echo ok || echo failed)" ok
  rb_rollout "$1"
}

# --- the target: a packaged chart and the images its values name
image_of() { k get "deploy/${fullname}-$1" -o jsonpath='{.spec.template.spec.containers[0].image}'; }
rb_candidate() {
  step "the target's chart and images"
  rb_expect "chart sha256" "$(sha256sum "$TARGET_CHART" | cut -d' ' -f1)" "$WANT_CHART_SHA256"
  mkdir -p "$work/untar"
  tar -xzf "$TARGET_CHART" -C "$work/untar"
  mv "$work/untar/werft" "$work/target"
  helm show values "$TARGET_CHART" | yq -o=json '.images' >"$work/target-images.json"
  cat "$work/target/files/release-images.json"
  image_repo=ghcr.io/jeongjaesoon/werft
  control_host_new="$(jq -r .controlHost.digest "$work/target-images.json")"
  egress_proxy_new="$(jq -r .egressProxy.digest "$work/target-images.json")"
  worker_new="$(jq -r '.workers[0].digest' "$work/target-images.json")"
  rb_expect "control host the chart names" "$(jq -r .controlHost.repository "$work/target-images.json")@${control_host_new}" "${image_repo}-control-host@${WANT_CONTROL_HOST}"
  rb_expect "egress proxy the chart names" "$(jq -r .egressProxy.repository "$work/target-images.json")@${egress_proxy_new}" "${image_repo}-egress-proxy@${WANT_EGRESS_PROXY}"
  rb_expect "worker the chart names" "$(jq -r '.workers[0].repository' "$work/target-images.json")@${worker_new}" "${image_repo}-worker@${WANT_WORKER}"
  old_api="$(image_of api)"
  old_proxy="$(image_of egress-proxy)"
  old_workers="$(env_of scheduler WORKER_IMAGES)"
  rb_build='{engine, sdkVersion, cliVersion}'
  echo "engine builds: $(jq -c ".[0].runtime | ${rb_build}" <<<"$old_workers") then $(jq -c ".[0].runtime | ${rb_build} + {restorableRuntimes}" "$work/target/files/release-images.json")"
  engine_moved="$(jq --argjson old "$old_workers" ".[0].runtime | ${rb_build} != (\$old[0].runtime | ${rb_build})" "$work/target/files/release-images.json")"
  [ "$engine_moved" = false ] ||
    rb_expect "the target's worker names the release's engine build as one it goes on from" \
      "$(jq --argjson old "$old_workers" '[.[0].runtime.restorableRuntimes[]? | {sdkVersion, cliVersion}] | index([$old[0].runtime | {sdkVersion, cliVersion}]) != null' "$work/target/files/release-images.json")" true
  rb_old_runtime_image="$(image_of conversation-runtime)"
  pass
}
# rb_running <when> <old|new>: the image each role's containers run, by the
# digest the node reports.
rb_running() {
  local seen component digest
  seen="$(k get pods -l "app.kubernetes.io/component in (${rb_components// /,})" -o json |
    jq -r '.items[] | select(.metadata.deletionTimestamp == null) | "\(.metadata.labels["app.kubernetes.io/component"]) \(.status.containerStatuses[].imageID | sub(".*@"; ""))"' | sort -u)"
  for component in $rb_components; do
    case "$2 $component" in
      "old egress-proxy") digest="${old_proxy##*@}" ;;
      "old conversation-runtime") digest="${rb_old_runtime_image##*@}" ;;
      "old "*) digest="${old_api##*@}" ;;
      "new egress-proxy") digest="$WANT_EGRESS_PROXY" ;;
      "new conversation-runtime") digest="$WANT_WORKER" ;;
      *) digest="$WANT_CONTROL_HOST" ;;
    esac
    rb_expect "running image $1, ${component}" "$(grep "^${component} " <<<"$seen" | paste -sd, -)" "${component} ${digest}"
  done
}

# --- how long the api was away, and what it cut
rb_mark() { date -u +%s >"$work/rb-mark-$1"; echo "MARK $1 $(date -u +%T)"; }
rb_at() { cat "$work/rb-mark-$1"; }
# rb_watch_api: every second, how many api Pods the Service has.
rb_watch_api() {
  while :; do
    echo "$(date -u +%s) $(kubectl -n "$NAMESPACE" get endpointslices -l "kubernetes.io/service-name=${fullname}-api" -o json 2>/dev/null |
      jq '[.items[].endpoints[]? | select(.conditions.ready)] | length' 2>/dev/null)" >>"$work/rb-api-ready"
    sleep 1
  done
}
# rb_probe_api: asks the Service twice a second from inside the cluster, over a
# new connection each time.
rb_probe_api() {
  while :; do
    kubectl -n "$NAMESPACE" exec deploy/fake-git -- bun -e '
      for (;;) {
        const at = Date.now();
        let seen;
        try {
          const answer = await fetch("http://werft-api:3000/readyz", { signal: AbortSignal.timeout(3000), keepalive: false });
          seen = answer.status;
        } catch (error) { seen = error.name; }
        console.log(at, seen, Date.now() - at);
        await Bun.sleep(Math.max(0, 500 - (Date.now() - at)));
      }' >>"$work/rb-probe" 2>/dev/null || true
    sleep 1
  done
}
# rb_away <what> <from mark> <to mark>: how long nothing answered between them.
rb_away() {
  awk -v from="$(rb_at "$2")" -v to="$(rb_at "$3")" -v what="$1" '
    $1 >= from && $1 <= to && $2 == "0" { none++ }
    $1 >= from && $1 <= to { all++ }
    END { printf "AWAY %s: %d of %d looks with no api Pod behind the Service\n", what, none, all }' "$work/rb-api-ready"
  awk -v from="$(rb_at "$2")000" -v to="$(rb_at "$3")000" -v what="$1" '
    $1 < from || $1 > to { next }
    { all++; if ($3 > slow) slow = $3 }
    $2 != 200 { bad++; kinds[$2]++; if (!start) start = $1; next }
    start { if ($1 - start > longest) longest = $1 - start; start = 0 }
    END { if (start && to - start > longest) longest = to - start
      printf "AWAY %s: %d of %d /readyz calls over %d s not 200, longest %.1f s, slowest answer %d ms", what, bad, all, (to - from) / 1000, longest / 1000, slow
      for (kind in kinds) printf ", %s x%d", kind, kinds[kind]
      print "" }' "$work/rb-probe"
}
# rb_cut <what> <from mark>: how the turns ended that did since then.
rb_cut() {
  echo "CUT $1, session turns by end: $(rb_sql "select coalesce(string_agg(x, ', '), 'none') from (select status || '/' || coalesce(terminal_reason, '-') || ' ' || count(*) as x from turns where ended_at >= to_timestamp($(rb_at "$2")) group by status, terminal_reason order by 1) s")"
  echo "CUT $1, conversation turns by end: $(rb_sql "select coalesce(string_agg(x, ', '), 'none') from (select state || '/' || coalesce(decision, '-') || '/' || coalesce(end_reason, '-') || ' ' || count(*) as x from conversation_turns where ended_at >= to_timestamp($(rb_at "$2")) group by state, decision, end_reason order by 1) s")"
}

# --- the rows of money, audit, sessions and checkpoints
rb_ledger_tables() {
  rb_sql "select distinct c.table_name from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
    where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and (c.table_name in ('receipts', 'authz_decisions', 'authz_decision_repeats', 'model_calls', 'checkpoints', 'sessions')
      or (c.column_name ~ '(usd|micros|cost|spent)' and c.data_type in ('numeric', 'bigint', 'integer'))) order by 1"
}
# rb_ledger <stage>: a copy that fails is a problem of its own, not the end.
rb_ledger() {
  local rc
  set +e
  (set -e; rb_ledger_copy "$1")
  rc=$?
  set -e
  [ "$rc" = 0 ] || rb_problem "the rows at $1 were not copied"
}
# Those rows as they are now, one JSON line each.
rb_ledger_copy() {
  local table
  if [ ! -s "$work/ledger-keys.json" ]; then
    rb_ledger_tables >"$work/ledger-tables"
    rb_sql "select json_object_agg(c.relname, k.names) from pg_class c join lateral (
      select array_agg(a.attname order by a.attname) as names from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
      where i.indrelid = c.oid and i.indisprimary) k on true
      where c.relnamespace = 'public'::regnamespace and c.relname in ($(sed "s/.*/'&'/" "$work/ledger-tables" | paste -sd, -))" >"$work/ledger-keys.json"
    echo "tables held to their rows: $(paste -sd' ' "$work/ledger-tables")"
  fi
  while read -r table; do
    echo "copy (select json_build_object('t', '${table}', 'r', to_jsonb(x)) from public.${table} x) to stdout with (format csv, delimiter e'\\x01', quote e'\\x02');"
  done <"$work/ledger-tables" |
    k exec -i deploy/postgres -- psql -U postgres -d sessions -v ON_ERROR_STOP=1 -q >"$work/ledger-$1.jsonl"
  echo "ledger $1: $(wc -l <"$work/ledger-$1.jsonl" | tr -d ' ') rows"
}
rb_ledger_compare() {
  bun "$here/rollback-ledger.ts" "$work/ledger-$1.jsonl" "$work/ledger-$2.jsonl" "$work/ledger-keys.json" "${s_old:-}" ||
    rb_problem "the rows of $1 are not all as they were at $2"
}

# rb_usage_gap <when>: the totals beside the calls they are of, in one
# statement. What stands between them stays as it was at the first look.
rb_usage_gap() {
  local seen gap
  seen="$(rb_sql "select t.calls || ' ' || t.input || ' ' || t.output || ' ' || t.cost || ' ' || u.calls || ' ' || u.input || ' ' || u.output || ' ' || u.cost || ' ' || t.n
    from (select coalesce(sum(calls), 0) as calls, coalesce(sum(input_tokens), 0) as input, coalesce(sum(output_tokens), 0) as output, coalesce(sum(cost_usd), 0) as cost, count(*) as n from provider_usage_totals) t,
      (select count(*) as calls, coalesce(sum(input_tokens), 0) as input, coalesce(sum(output_tokens), 0) as output, coalesce(sum(cost_usd), 0) as cost from provider_usage) u")"
  echo "usage $1: totals $(cut -d' ' -f1-4 <<<"$seen"), calls $(cut -d' ' -f5-8 <<<"$seen"), rows of totals $(cut -d' ' -f9 <<<"$seen")"
  gap="$(awk '{ printf "%d %d %d %.6f", $1 - $5, $2 - $6, $3 - $7, $4 - $8 }' <<<"$seen")"
  [ -n "${rb_gap_first:-}" ] || rb_gap_first="$gap"
  rb_expect "totals less calls (calls, input, output, USD), $1" "$gap" "$rb_gap_first"
}

# --- a backup with the servers up: the dump and the sums of every table read
# one snapshot, then it is restored into another database and summed again.
rb_table_sums="select format('select %L || '' '' || count(*) || '' '' || coalesce(md5(string_agg(h, null::text order by h)), ''-'') from (select md5(x::text) as h from %I.%I x) y', schemaname || '.' || tablename, schemaname, tablename) from pg_tables where schemaname in ('public', 'drizzle') order by 1 \\gexec"
rb_backup() {
  k exec -i deploy/postgres -- psql -U postgres -d sessions -v ON_ERROR_STOP=1 -Atq >"$work/rb-sums-backup" <<EOF
begin isolation level repeatable read;
select pg_export_snapshot() as snap \\gset
\\setenv SNAP :snap
\\! pg_dump -U postgres -Fc -d sessions --snapshot="\$SNAP" -f /tmp/rb.dump || echo "pg_dump failed"
${rb_table_sums}
commit;
EOF
  echo "backup: $(k exec deploy/postgres -- stat -c '%s bytes' /tmp/rb.dump </dev/null), $(wc -l <"$work/rb-sums-backup" | tr -d ' ') tables"
  k exec deploy/postgres -- createdb -U postgres rb_restored </dev/null
  k exec deploy/postgres -- pg_restore -U postgres --exit-on-error -d rb_restored /tmp/rb.dump </dev/null
  echo "$rb_table_sums" | k exec -i deploy/postgres -- psql -U postgres -d rb_restored -v ON_ERROR_STOP=1 -Atq >"$work/rb-sums-restored"
  k exec deploy/postgres -- dropdb -U postgres rb_restored </dev/null
  k exec deploy/postgres -- rm -f /tmp/rb.dump </dev/null
  [ "$(wc -l <"$work/rb-sums-backup" | tr -d ' ')" -gt 100 ] || fail "too few tables were compared"
  diff "$work/rb-sums-backup" "$work/rb-sums-restored" >"$work/rb-sums-diff" || fail "restored otherwise: $(cut -c1-120 "$work/rb-sums-diff" | head -n 5)"
  echo "the restored database has the same $(wc -l <"$work/rb-sums-restored" | tr -d ' ') tables, row for row: $(grep -E 'public.(sessions|checkpoints|receipts|provider_usage) ' "$work/rb-sums-restored" | cut -d' ' -f1,2 | paste -sd' ' -)"
}

# --- roles
rb_roles() {
  KIND_API_URL="http://127.0.0.1:${API_PORT}" bun "$here/rollback-roles.ts" "$1" "$STATE_DIR/rb-roles.json" "${auth}.approve" "${2:-}"
}
rb_roles_setup() { rb_roles people; rb_roles sessions; rb_roles hide; }
rb_roles_hidden() { rb_roles hidden "$rb_stage"; }
rb_roles_check() { rb_roles check "$rb_stage"; }
rb_roles_later() { rb_roles later "$rb_stage"; }
# rb_stage_roles <stage> [later]
rb_stage_roles() {
  rb_stage="$1"
  rb_try "roles and what they see, $1" rb_roles_check
  rb_try "hidden, booked and asked-for conversations, $1" rb_roles_hidden
  [ -z "${2:-}" ] || rb_try "changes made at $1" rb_roles_later
}
# The first owner by password again, and a key of theirs.
rb_owner_signs_in() {
  (kind_release_key "http://127.0.0.1:${API_PORT}" "$STATE_DIR/rb-key-back")
  auth="$STATE_DIR/rb-key-back" get "/v1/sessions/$s1" >/dev/null
  rm -f "$STATE_DIR/rb-key-back" "$STATE_DIR/rb-key-back.approve"
  echo "the first owner signed in and issued a key"
}

rb_verdict() {
  local verdict
  verdict="$(k logs "job/${fullname}-upgrade-check" | jq -c 'select(.verdict)')"
  echo "upgrade-check: ${verdict}"
  rb_expect "$1: upgrade-check" "$(jq -r '"\(.verdict) affected=\(.affected | length)"' <<<"$verdict")" "proceed affected=0"
}

rb_deployed_revision() { helm history "$RELEASE" --namespace "$NAMESPACE" -o json | jq '[.[] | select(.status == "deployed")] | last.revision'; }
# rb_refusal <name> <message>: the Secret is already changed; the page's first
# upgrade must stop at the migrate Job and leave the release as it was.
rb_refusal() {
  local revision pods migrations
  revision="$(rb_deployed_revision)"
  pods="$(rb_pods)"
  migrations="$(rb_migration_count)"
  rb_expect "$1: the upgrade is refused" \
    "$(if rb_docs_run "$1" 'deployed_values()' '> proxy-phase.json' >"$work/rb-$1.log" 2>&1; then echo went through; else echo refused; fi)" refused
  grep -v '^ ' "$work/rb-$1.log" | grep -iE 'error|failed|refus' | head -n 8 || true
  k logs "job/${fullname}-migrate" --tail=40 >"$work/rb-$1-migrate.log" 2>&1 || true
  grep -F "$2" "$work/rb-$1-migrate.log" | head -n 3 | cut -c1-500 || tail -n 10 "$work/rb-$1-migrate.log"
  rb_expect "$1: the migrate Job says why" "$(grep -qF "$2" "$work/rb-$1-migrate.log" && echo yes || echo no)" yes
  rb_expect "$1: deployed revision" "$(rb_deployed_revision)" "$revision"
  rb_expect "$1: applied migrations" "$(rb_migration_count)" "$migrations"
  rb_expect "$1: the release's Pods are the same" "$([ "$(rb_pods)" = "$pods" ] && echo same || echo changed)" same
  rb_expect "$1: Pods not ready or restarted" "$(rb_unhealthy)" 0
}

rb_refusals() {
  local owner saved patch
  step "upgrades the page or the database reference says are refused"
  # The stand-in database's password: compose's public default, in deps.yaml.
  owner="$(sed -n 's/.*POSTGRES_PASSWORD, value: \([^}]*\)}.*/\1/p' "$here/deps.yaml")"
  rb_expect "the database owner's password is compose's default" "$([ "$owner" = dev ] && echo yes || echo no)" yes
  rb_docs_prepare
  saved="$work/rb-app-url"
  patch="$work/rb-patch"
  k get secret werft -o 'jsonpath={.data.APP_DATABASE_URL}' >"$saved"

  k patch secret werft --type=json -p '[{"op":"remove","path":"/data/APP_DATABASE_URL"}]' >/dev/null
  rb_refusal no-app-url 'APP_DATABASE_URL is required'

  printf '{"data":{"APP_DATABASE_URL":"%s"}}' \
    "$(printf 'postgresql://werft_app:%s@postgres:5432/sessions' "$owner" | base64 | tr -d '\n')" >"$patch"
  k patch secret werft --patch-file "$patch" >/dev/null
  rb_refusal app-password-is-owners 'must differ from the migrating role'

  printf '{"data":{"APP_DATABASE_URL":"%s"}}' "$(cat "$saved")" >"$patch"
  k patch secret werft --patch-file "$patch" >/dev/null
  rb_expect "the Secret is back as it was" \
    "$([ "$(k get secret werft -o 'jsonpath={.data.APP_DATABASE_URL}')" = "$(cat "$saved")" ] && echo yes || echo no)" yes
  rm -f "$saved" "$patch"
  pass
}

rb_before() {
  rb_watch_api &
  follow_pids="${follow_pids} $!"
  rb_probe_api &
  follow_pids="${follow_pids} $!"
  rb_pg "on the installed release"
  rb_refusals
  rb_pg "the refused upgrades"
  step "roles on ${FROM_RELEASE}"
  rb_try "people, teams and shared sessions are made" rb_roles_setup
  rb_stage_roles released
  pass
  step "sessions for the rollback"
  rb_migrations_old="$(rb_migration_count)"
  echo "migrations of ${FROM_RELEASE}: ${rb_migrations_old}"
  rb_a2="$(new_session '{"id":"rb-a2","steps":[],"final":"A2 first answer"}')"
  wait_turn "$rb_a2" 1
  rb_pause "$rb_a2"
  rb_a2_checkpoint="$(rb_checkpoint "$rb_a2")"
  rb_t2="$(new_session '{"id":"rb-t2","steps":[],"final":"T2 first answer"}')"
  wait_turn "$rb_t2" 1
  rb_pause "$rb_t2"
  rb_t2_checkpoint="$(rb_checkpoint "$rb_t2")"
  rb_a1="$(new_session '{"id":"rb-a1","final":"A1 first answer","steps":[]}')"
  wait_turn "$rb_a1" 1
  post "/v1/sessions/${rb_a1}/messages" "$(jq -nc '{message: ("GATE-SPEC " + ({id: "rb-a1-wait", final: "A1 second answer", steps: [{tool: "Write", input: {file_path: ".kube/a1.txt", content: "a1\n"}}]} | tojson))}')" >/dev/null
  wait_session "waiting for input" '.status == "needs_input"' "$rb_a1"
  rb_a1_request="$(rb_request "$rb_a1")"
  rb_a1_worker="$(worker_pods "$rb_a1")"
  rb_try "a backup of ${FROM_RELEASE} restores into another database" rb_backup
  echo "A1 ${rb_a1} waits on ${rb_a1_request} in ${rb_a1_worker}; A2 ${rb_a2} and T2 ${rb_t2} paused"
  pass
}

# The scheduler env of a revision, out of its manifest (no secret is in it).
rb_scheduler_env() {
  helm get manifest "$RELEASE" --namespace "$NAMESPACE" --revision "$1" |
    kubectl create --dry-run=client -o json -f - |
    jq -rs --arg d "${fullname}-scheduler" --arg n "$2" \
      '[.[] | (.items? // [.])[] | select(.kind == "Deployment" and .metadata.name == $d)
        | .spec.template.spec.containers[0].env[] | select(.name == $n) | .value] | first // ""'
}

rb_on_release() { [ "$(pod_image "$1")" = "$(jq -r '.[0].image' <<<"$old_workers")" ] || fail "$1 does not run on ${FROM_RELEASE}'s worker: $(pod_image "$1")"; }
# rb_new_worker <what> <sid>: it runs on the target's worker, by the image and
# by the version that worker logs.
rb_new_worker() {
  rb_expect "$1: its worker" "$(pod_image "$2")" "${image_repo}-worker@${worker_new}"
  rb_expect "$1: the version its worker logs" \
    "$(k logs -l "werft.session-id=$2" --tail=-1 2>/dev/null | jq -Rrs '[splits("\n") | fromjson? | objects | select(.service == "werft-worker") | .version] | unique | join(",")')" "v${rb_version:-0.11.0}"
}
rb_on_target() { [ "$(pod_image "$1")" = "${image_repo}-worker@${worker_new}" ] || fail "$1 does not run on this checkout's worker: $(pod_image "$1")"; }

rb_answer_a1() {
  echo "A1 $(rb_status "$rb_a1"), asks $(rb_request "$rb_a1"), before ${rb_a1_request}; worker $(worker_pods "$rb_a1"), before ${rb_a1_worker}"
  prefix_kept "$rb_a1" "$work/ids-rb-${rb_a1}"
  rb_settle "$rb_a1"
  rb_next "$rb_a1" next "A1 third answer" "A1 first answer"
  rb_pause "$rb_a1"
}
# rb_waits <name> <sid>: asked for on the older release, it stops with what it
# saved, and no worker runs.
rb_waits() {
  local checkpoint answer
  checkpoint="$(rb_checkpoint "$2")"
  answer="$(post "/v1/sessions/$2/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/$2" | jq .revision)" '{expected_revision: $r}')" || true)"
  echo "$1: resume answered $(jq -c '{status, error: .error.code}' <<<"$answer")"
  wait_session "waiting for its recovery" '.admission_state == "recovery_required"' "$2"
  rb_expect "$1 on ${FROM_RELEASE}: why it waits" "$(rb_sql "select restore_failure_reason from sessions where id = '$2'")" incompatible_checkpoint
  rb_expect "$1 on ${FROM_RELEASE}: its checkpoint" "$(rb_checkpoint "$2")" "$checkpoint"
  rb_expect "$1 on ${FROM_RELEASE}: worker Pods" "$(worker_pods "$2")" ""
  get "/v1/sessions/$2" | jq -c --arg n "$1" '{session: $n, status, available_actions, start_fresh_available, attention}' | cut -c1-500
  rb_sql "select 'turns ' || count(*) || ', cost ' || coalesce((select sum(cost_usd) from provider_usage where session_id = '$2'), 0) from turns where session_id = '$2'" | tee "$work/rb-waits-$2"
}
# rb_reopens <name> <sid> <final> <text of an earlier turn> [steps]: back on
# the newer release, what makes it go on, and that nothing of it ran meanwhile.
rb_reopens() {
  local name="$1" sid="$2" answer _
  echo "${name} on the target again, before it is asked: $(rb_status "$sid")"
  rb_expect "${name}: turns and cost while it waited" "$(rb_sql "select 'turns ' || count(*) || ', cost ' || coalesce((select sum(cost_usd) from provider_usage where session_id = '${sid}'), 0) from turns where session_id = '${sid}'")" "$(cat "$work/rb-waits-${sid}")"
  echo "SEEN ${name}, goes on by itself: $([ "$(get "/v1/sessions/${sid}" | jq -r .admission_state)" = recovery_required ] && echo no || echo yes)"
  answer="$(get "/v1/sessions/${sid}" | jq -c '[.available_actions[]? | tostring]')"
  rb_expect "${name}: retry_restore is offered" "$(jq 'any(.[]; test("retry_restore"))' <<<"$answer")" true
  if [ "$name" = T2 ]; then
    answer="$(post "/v1/sessions/${sid}/messages" '{"message":"GATE-SPEC {\"id\":\"rb-early\",\"steps\":[],\"final\":\"early\"}"}' 2>/dev/null || true)"
    echo "SEEN ${name}, a message before retry_restore: $(jq -c '{status, error: .error.code}' <<<"$answer")"
  fi
  answer="$(post "/v1/sessions/${sid}/recovery-decisions" "$(jq -nc --argjson r "$(get "/v1/sessions/${sid}" | jq .revision)" '{expected_revision: $r, reason: "upgraded again", decision: "retry_restore"}')" || true)"
  echo "${name}: retry_restore answered $(cut -c1-300 <<<"$answer")"
  rb_expect "${name}: retry_restore is taken" "$(jq -r 'if .error then .error.code else "taken" end' <<<"$answer")" taken
  rb_next "$sid" next "$3" "$4" "${5:-[]}"
  rb_on_target "$sid"
  rb_expect "${name}: messages that ran as more than one turn" "$(rb_sql "select count(*) from (select message from turns where session_id = '${sid}' group by 1 having count(*) > 1) d")" 0
}
rb_finish_b2() {
  echo "B2 $(rb_status "$rb_b2"), turns $(rb_turns "$rb_b2"), worker $(worker_pods "$rb_b2"), before ${rb_b2_worker}"
  prefix_kept "$rb_b2" "$work/ids-rb-${rb_b2}"
  rb_settle "$rb_b2"
  echo "B2's worker at the end of the turn: $(worker_pods "$rb_b2")"
  rb_pause "$rb_b2"
  rb_waits B2 "$rb_b2"
}
rb_open_a2() {
  prefix_kept "$rb_a2" "$work/ids-rb-${rb_a2}"
  rb_resume "$rb_a2" "$rb_a2_checkpoint"
  rb_next "$rb_a2" 2 "A2 second answer" "A2 first answer"
  rb_pause "$rb_a2"
}
rb_open_b1() { prefix_kept "$rb_b1" "$work/ids-rb-${rb_b1}"; rb_waits B1 "$rb_b1"; }
rb_open_t2() { prefix_kept "$rb_t2" "$work/ids-rb-${rb_t2}"; rb_waits T2 "$rb_t2"; }
# T5 has no repository and downloads on. On this checkout it installs, compiles
# and leaves Go's module directories unwritable; the release goes on with that
# workspace. The answers are told from the commands by what the shell fills in.
rb_bash() { jq -nc --arg c "$1" '[{tool: "Bash", input: {description: "rollback scene", command: $c}}]'; }
# shellcheck disable=SC2016
rb_tools='echo "tools=$(for t in npm go make gcc pip3 curl jq; do if command -v $t >/dev/null; then printf "+$t"; else printf "/$t"; fi; done)"'
# shellcheck disable=SC2016
rb_kit_make='mkdir -p kit && cd kit && npm init -y >/dev/null && npm install is-odd@3.0.1 >/dev/null 2>&1; echo "npm=$?"
echo "int main(void) { return 42; }" >a.c && gcc -o a a.c; ./a; echo "ran=$?"
GOFLAGS=-mod=mod go mod download rsc.io/quote@v1.5.2; echo "go=$?"
d="$(go env GOMODCACHE)/rsc.io/quote@v1.5.2"; [ -d "$d" ] && [ ! -w "$d" ]; echo "locked=$?"'
# shellcheck disable=SC2016
rb_kit_read='cd kit; ls -A | tr "\n" " "; ./a; echo "again=$? $(cksum <a.c | tr " " -) modules=$(ls node_modules 2>/dev/null | wc -l | tr -d " ")"'
rb_make_t5() {
  rb_next "$rb_t5" 2 "T5 kit made" "asked" "$(rb_bash "${rb_tools}
${rb_kit_make}")"
  said "$rb_t5" 'tools=\+npm\+go\+make\+gcc\+pip3\+curl\+jq'
  said "$rb_t5" 'npm=0'
  said "$rb_t5" 'ran=42'
  said "$rb_t5" 'go=0'
  said "$rb_t5" 'locked=0'
  rb_pause "$rb_t5"
}
rb_open_t5() { prefix_kept "$rb_t5" "$work/ids-rb-${rb_t5}"; rb_waits T5 "$rb_t5"; }
rb_again_t5() {
  rb_reopens T5 "$rb_t5" "T5 third answer" "T5 kit made" "$(rb_bash "${rb_tools}
${rb_kit_read}")"
  said "$rb_t5" 'again=42 '
  rb_next "$rb_t5" next "T5 fourth answer" "T5 third answer" "$(rb_bash 'cd kit; gcc -o b a.c; ./b; echo "rebuilt=$?"')"
  said "$rb_t5" 'rebuilt=42'
  rb_pause "$rb_t5"
}
# What an admin chose stays; the workspace's default for new agents is on since
# upgrade.sh's last check, and the release has that setting too.
rb_packages_old() {
  local now made
  now="$(agent_packages)"
  echo "public package downloads after the rollback: ${now}"
  [ "$now" = "$rb_packages" ] || fail "the rollback changed an agent's downloads: ${rb_packages}"
  made="$(new_agent rollback-made)"
  echo "an agent made on the rolled back release: ${made}"
  [ "$made" = true ] || fail "an agent made on the rolled back release starts with downloads ${made}"
}
rb_packages_again() {
  local now
  now="$(agent_packages)"
  echo "public package downloads after the second upgrade: ${now}"
  jq -e --argjson b "$rb_packages" '. as $n | all($b | to_entries[]; $n[.["key"]] == .value) and $n["rollback-made"] == true' <<<"$now" >/dev/null ||
    fail "an agent's downloads changed: ${rb_packages}"
}
# A key issued on this checkout, on the release.
rb_new_key() {
  echo "keys of the new form: $(grep -c 'Bearer werft_' "$STATE_DIR/rb-key" || true)"
  auth="$STATE_DIR/rb-key" get "/v1/sessions/$s1" | jq -e --arg s "$s1" '.session_id == $s or .id == $s' >/dev/null || fail "the key read no session"
}
rb_kept_s1() { prefix_kept "$s1" "$work/ids-rb-${s1}"; }
rb_new_c1() {
  local c1
  c1="$(new_session '{"id":"rb-c1","steps":[],"final":"C1 first answer"}')"
  echo "$c1" >"$work/rb-c1"
  wait_turn "$c1" 1
  rb_next "$c1" 2 "C1 second answer" "C1 first answer"
  rb_pause "$c1"
}
rb_new_c2() {
  local c2
  c2="$(new_session '{"id":"rb-c2","final":"C2 first answer","steps":[{"tool":"Write","input":{"file_path":".kube/c2.txt","content":"c2\n"}}]}')"
  echo "$c2" >"$work/rb-c2"
  wait_session "waiting for input" '.status == "needs_input"' "$c2"
  rb_request "$c2" >"$work/rb-c2-request"
}
# rb_follow_up <phase>: one more message in a topic begun before the rollback.
rb_follow_up() {
  local topic
  topic="$(jq -rs '[.[] | select(.phase == "rollback_before")][0].topic_id' "$work/dm-sent.jsonl")"
  console POST "/v1/agents/${agent}/dm/messages" "$(jq -nc --arg t "$topic" --arg p "$1" \
    '{topic_id: $t, client_message_id: "rb-follow-\($p)", body: ("GATE-SPEC " + ({id: "rb-follow-\($p)", steps: [{tool: "mcp__conversation__reply", input: {body: "follow \($p)", reason: "asked"}}], final: "done"} | tojson))}')" |
    jq -c --arg p "follow_$1" '{id, topic_id, not_started, phase: $p}' >>"$work/dm-sent.jsonl"
}
rb_follow_after() { rb_follow_up after; }
rb_follow_again() { rb_follow_up again; }

# The checks after the second upgrade.
rb_again_c2() {
  local c2
  c2="$(cat "$work/rb-c2")"
  [ "$(rb_request "$c2")" = "$(cat "$work/rb-c2-request")" ] || fail "C2 waits on $(rb_request "$c2")"
  rb_allow "$c2" "$(cat "$work/rb-c2-request")"
  wait_turn "$c2" 1
  rb_next "$c2" 2 "C2 second answer" "C2 first answer"
  rb_pause "$c2"
}
rb_again_c1() {
  local c1
  c1="$(cat "$work/rb-c1")"
  rb_resume "$c1" "$(rb_checkpoint "$c1")"
  rb_next "$c1" 3 "C1 third answer" "C1 second answer"
  rb_on_target "$c1"
  rb_pause "$c1"
}
rb_again_b1() {
  rb_reopens B1 "$rb_b1" "B1 second answer" "B1 first answer"
  rb_file "$rb_b1" b1.txt b1
  rb_pause "$rb_b1"
}
rb_again_b2() {
  rb_reopens B2 "$rb_b2" "B2 third answer" "B2 first answer"
  rb_file "$rb_b2" b2.txt b2
  rb_pause "$rb_b2"
}
rb_again_t2() {
  rb_reopens T2 "$rb_t2" "T2 third answer" "T2 second answer"
  rb_pause "$rb_t2"
}
rb_again_a1() {
  rb_resume "$rb_a1" "$(rb_checkpoint "$rb_a1")"
  rb_next "$rb_a1" next "A1 fourth answer" "A1 third answer"
  rb_pause "$rb_a1"
}

rb_old_calls() {
  old_reads "$work/old-rb-back.json"
  diff "$work/old-${FROM_RELEASE}.json" "$work/old-rb-back.json"
}

# rb_before_older: the page's command ahead of the rollback, until no session
# is at work for a call on GitHub. One that is, is a long turn marked as such.
rb_before_older() {
  local out="$work/rb-older" seen="" n
  step "the page's command before the rollback"
  rb_m1="$(new_session '{"id":"rb-m1","steps":[],"final":"M1 first answer"}')"
  wait_turn "$rb_m1" 1
  post "/v1/sessions/${rb_m1}/messages" "$(jq -nc '{message: ("GATE-SPEC " + ({id: "rb-m1-long", final: "M1 second answer",
    steps: [range(1; 11) | {delayMs: 12000, tool: "Read", input: {file_path: "README.md", offset: ., limit: 1}}]} | tojson))}')" >/dev/null
  for n in $(seq 1 60); do
    [ "$(rb_sql "select count(*) from turns where session_id = '${rb_m1}' and sequence = 2 and status = 'running'")" = 0 ] || break
    sleep 1
  done
  rb_sql "update turns set requester_auth = requester_auth || jsonb_build_object('root', jsonb_build_object('mention_id', gen_random_uuid())) where session_id = '${rb_m1}' and sequence = 2"
  rb_expect "github_mentions_since before it" "$(rb_sql "select count(*) from installation_config where key = 'github_mentions_since'")" 1
  for n in $(seq 1 40); do
    rb_docs_run "older-${n}" '--before-older-release' >"$out" 2>&1 || { rb_problem "the page's command before the rollback failed"; cat "$out"; break; }
    [ "$n" != 1 ] || cat "$out"
    seen="$(sed -n 's/^[0-9:]* \({.*\)$/\1/p' "$out" | jq -cR 'fromjson? | select(has("sessions_at_work")) | .sessions_at_work' | tail -n 1)"
    [ "$n" != 1 ] || rb_expect "sessions_at_work the first time" "$seen" "[\"${rb_m1}\"]"
    [ "$seen" != '[]' ] || break
    sleep 10
  done
  echo "sessions_at_work after ${n} runs: ${seen}"
  tail -n 2 "$out"
  rb_expect "sessions_at_work in the end" "$seen" '[]'
  rb_expect "github_mentions_since after it" "$(rb_sql "select count(*) from installation_config where key = 'github_mentions_since'")" 0
  rb_pause "$rb_m1"
  pass
}
rb_main() {
  local component count rolled_back started verdict phase tally
  step "the first upgrade: the time away, the turns, the roles"
  rb_away "first upgrade" first_start first_end
  rb_cut "first upgrade" first_start
  echo "A1 after the upgrade: $(rb_status "$rb_a1"), turns $(rb_turns "$rb_a1"), worker $(worker_pods "$rb_a1"), before ${rb_a1_worker}"
  rb_expect "servers after the first upgrade" "$(replicas)" "$replicas_before"
  rb_stage_roles upgraded later
  rb_since "after the first upgrade"
  rb_health "after the first upgrade" pg "$(rb_at first_end)"
  pass

  step "sessions made on the upgraded release"
  rb_resume "$rb_t2" "$rb_t2_checkpoint"
  rb_next "$rb_t2" 2 "T2 second answer" "T2 first answer"
  rb_expect "T2's worker" "$(pod_image "$rb_t2")" "${image_repo}-worker@${worker_new}"
  rb_pause "$rb_t2"
  rb_t2_checkpoint="$(rb_checkpoint "$rb_t2")"
  rb_t5="$(post /v1/sessions "$(jq -nc --arg a "$(jq -r .id <<<"$downloads")" \
    '{agent_id: $a, message: ("GATE-SPEC " + ({id: "rb-t5", steps: [], final: "asked"} | tojson))}')" | jq -r .session_id)"
  wait_turn "$rb_t5" 1
  rb_try "T5 installs and compiles on this checkout" rb_make_t5
  rb_t5_checkpoint="$(rb_checkpoint "$rb_t5")"
  rb_packages="$(agent_packages)"
  rb_expect "warm seats held" "$(rb_sql 'select count(*) from worker_launches where warm and slot_released_at is null')" 0
  rb_b1="$(new_session '{"id":"rb-b1","final":"B1 first answer","steps":[{"tool":"Write","input":{"file_path":".kube/b1.txt","content":"b1\n"}}]}')"
  wait_session "waiting for input" '.status == "needs_input"' "$rb_b1"
  rb_allow "$rb_b1" "$(rb_request "$rb_b1")"
  wait_turn "$rb_b1" 1
  rb_expect "B1's worker" "$(pod_image "$rb_b1")" "${image_repo}-worker@${worker_new}"
  rb_pause "$rb_b1"
  rb_b1_checkpoint="$(rb_checkpoint "$rb_b1")"
  # A finished turn with a file, then one that runs into the rollback.
  rb_b2="$(new_session '{"id":"rb-b2","final":"B2 first answer","steps":[{"tool":"Write","input":{"file_path":".kube/b2.txt","content":"b2\n"}}]}')"
  wait_session "waiting for input" '.status == "needs_input"' "$rb_b2"
  rb_allow "$rb_b2" "$(rb_request "$rb_b2")"
  wait_turn "$rb_b2" 1
  post "/v1/sessions/${rb_b2}/messages" "$(jq -nc '{message: ("GATE-SPEC " + ({id: "rb-b2-long", final: "B2 second answer",
    steps: [range(1; 31) | {delayMs: 12000, tool: "Read", input: {file_path: "README.md", offset: ., limit: 1}}]} | tojson))}')" >/dev/null
  for _ in $(seq 1 120); do [ -n "$(worker_pods "$rb_b2")" ] && break; sleep 1; done
  sleep 30
  rb_b2_worker="$(worker_pods "$rb_b2")"
  echo "B1 ${rb_b1} paused at ${rb_b1_checkpoint}; B2 ${rb_b2} $(rb_status "$rb_b2") in ${rb_b2_worker} on $(pod_image "$rb_b2")"
  # Turns sent every few seconds from before the rollback to after the second upgrade.
  rm -f "$work/dm-stop"
  echo rollback_before >"$work/dm-phase"
  send_dms 1000 &
  traffic_pid=$!
  sleep 30
  rb_marks "$s1" "$rb_a1" "$rb_a2" "$rb_t2" "$rb_t5" "$rb_b1" "$rb_b2"
  node_room "before the rollback"
  (kind_release_key "http://127.0.0.1:${API_PORT}" "$STATE_DIR/rb-key") || rb_problem "no key was issued on this checkout"
  pass

  step "upgrade-check by hand before the rollback"
  helm history "$RELEASE" --namespace "$NAMESPACE"
  rb_page_revision
  echo "revision ${rb_revision}: workers $(rb_scheduler_env "$rb_revision" WORKER_IMAGES)"
  rb_expect "the revision's workers" "$(rb_scheduler_env "$rb_revision" WORKER_IMAGES)" "$old_workers"
  verdict="$(k exec "deploy/${fullname}-api" -- env \
    UPGRADE_DEPLOYED_WORKER_IMAGES="$(env_of scheduler WORKER_IMAGES)" \
    UPGRADE_DEPLOYED_WORKER_GATEWAY_URL="$(env_of scheduler WORKER_GATEWAY_URL)" \
    WORKER_GATEWAY_URL="$(rb_scheduler_env "$rb_revision" WORKER_GATEWAY_URL)" \
    WORKER_IMAGES="$(rb_scheduler_env "$rb_revision" WORKER_IMAGES)" \
    bun run apps/control-host/src/cli/upgrade-check.ts)" || echo "upgrade-check by hand ended nonzero"
  verdict="$(jq -cR 'fromjson? | select(.verdict)' <<<"$verdict")"
  echo "$verdict" | cut -c1-3000
  if [ "$engine_moved" = true ]; then
    rb_expect "upgrade-check before the rollback" "$(jq -r .verdict <<<"$verdict")" refused
    rb_expect "it names B1, T2 and T5" "$(jq --arg a "$rb_b1" --arg b "$rb_t2" --arg c "$rb_t5" '[$a, $b, $c] - [.affected[].sessionId] | length' <<<"$verdict")" 0
    rb_expect "it names none of those the release saved" "$(jq --arg a "$s1" --arg b "$rb_a2" '[.affected[].sessionId | select(. == $a or . == $b)] | length' <<<"$verdict")" 0
  else
    rb_expect "upgrade-check before the rollback" "$(jq -r '"\(.verdict) affected=\(.affected | length)"' <<<"$verdict")" "proceed affected=0"
  fi
  pass

  rb_before_older
  step "helm rollback to ${FROM_RELEASE}, by the guide's order"
  count="$(rows)"
  rb_migrations="$(rb_migration_count)"
  echo "migrations: ${rb_migrations_old} on ${FROM_RELEASE}, ${rb_migrations} on this checkout"
  rb_expect "applied migrations, as the target's files" "$rb_migrations" "$(find "$root/packages/db/migrations" -name '*.sql' | wc -l | tr -d ' ')"
  rb_try "a backup of the target restores into another database" rb_backup
  rb_pg "before the rollback"
  rb_usage_gap "before the rollback"
  rb_ledger before-rollback
  echo rollback >"$work/dm-phase"
  rb_mark back_start
  rb_expect "helm rollback" "$(rb_docs_run back-helm 'rollback werft <revision>' >&2 && echo ok || echo failed)" ok
  echo "helm rollback ended after $(($(date -u +%s) - $(rb_at back_start))) s"
  rb_rollout "after the rollback"
  rb_mark back_up
  rolled_back="$(rb_at back_up)"
  echo rolled_back >"$work/dm-phase"
  rb_ledger after-rollback
  rb_ledger_compare before-rollback after-rollback
  rb_expect "servers after the rollback" "$(replicas)" "$replicas_before"
  rb_away "rollback" back_start back_up
  rb_running "after the rollback" old
  rb_usage_gap "after the rollback"
  helm history "$RELEASE" --namespace "$NAMESPACE"
  rb_pods
  for component in api slack scheduler reconciler; do
    rb_expect "${component} image" "$(image_of "$component")" "$old_api"
  done
  rb_expect "egress proxy image" "$(image_of egress-proxy)" "$old_proxy"
  rb_expect "conversation runtime image" "$(image_of conversation-runtime)" "$rb_old_runtime_image"
  rb_expect "scheduler's workers" "$(env_of scheduler WORKER_IMAGES)" "$old_workers"
  rb_expect "applied migrations" "$(rb_migration_count)" "$rb_migrations"
  rb_expect "session rows" "$(rows | cut -d' ' -f1)" "$(cut -d' ' -f1 <<<"$count")"
  echo "sessions and checkpoints: ${count} before, $(rows) after"
  rb_pg "the rollback itself"
  rb_expect "postgres ERROR, FATAL, PANIC lines of the rollback itself" "$rb_pg_errors" 0
  open_api
  echo "B2 right after the rollback: $(rb_status "$rb_b2"), worker $(worker_pods "$rb_b2")"
  pass

  step "the owner and the roles on the rolled back release"
  rb_try "the first owner signs in with the password" rb_owner_signs_in
  rb_try "the moved model calls read as on ${FROM_RELEASE}" rb_old_calls
  rb_stage_roles rolled-back
  pass

  step "sessions on the rolled back release"
  rb_try "A1, waiting since before the upgrade, is answered and goes on" rb_answer_a1
  rb_try "B2, running through the rollback, ends its turn and waits" rb_finish_b2
  rb_try "A2, paused since before the upgrade, goes on" rb_open_a2
  rb_try "B1, checkpoint of the newer worker, waits" rb_open_b1
  rb_try "T2, its last turn on the newer release, waits" rb_open_t2
  rb_try "T5, packages and a build of the newer worker, waits" rb_open_t5
  rb_try "agents keep their public package downloads" rb_packages_old
  rb_try "a key issued on the newer release reads a session" rb_new_key
  rb_try "S1, ended before the rollback, keeps its events" rb_kept_s1
  rb_try "a new session runs two turns" rb_new_c1
  rb_try "a follow-up in a DM topic of the newer release" rb_follow_after
  rb_try "changes made at rolled-back" rb_roles_later
  rb_try "a new session waits for an approval" rb_new_c2
  echo "rolled back for $(($(date -u +%s) - rolled_back)) s"
  rb_cut "rollback" back_start
  rb_health "after the rollback" judge "$rolled_back"
  pass

  step "upgrade again to this checkout, by the page's commands"
  count="$(rows)"
  echo again >"$work/dm-phase"
  rb_docs_prepare
  rb_usage_gap "before the second upgrade"
  rb_ledger before-again
  rb_pg "before the second upgrade"
  rb_mark again_start
  rb_phase_proxy " again"
  rb_expect "egress proxy image after its phase" "$(image_of egress-proxy)" "${image_repo}-egress-proxy@${egress_proxy_new}"
  rb_expect "api image after the proxy phase" "$(image_of api)" "$old_api"
  rb_phase_control " again"
  rb_expect "servers after the control phase" "$(replicas)" "$replicas_before"
  rb_expect "api image after the control phase" "$(image_of api)" "${image_repo}-control-host@${control_host_new}"
  rb_expect "workers after the control phase" "$(env_of scheduler WORKER_IMAGES)" "$old_workers"
  rb_phase_workers " again"
  rb_mark again_end
  rb_away "second upgrade" again_start again_end
  rb_ledger after-again
  rb_ledger_compare before-again after-again
  rb_running "after the second upgrade" new
  rb_usage_gap "after the second upgrade"
  rb_expect "newest worker" "$(env_of scheduler WORKER_IMAGES | jq -r '.[0].image')" "${image_repo}-worker@${worker_new}"
  echo upgraded_again >"$work/dm-phase"
  rb_pg "the second upgrade itself"
  helm history "$RELEASE" --namespace "$NAMESPACE"
  rb_expect "applied migrations" "$(rb_migration_count)" "$rb_migrations"
  rb_expect "session rows" "$(rows | cut -d' ' -f1)" "$(cut -d' ' -f1 <<<"$count")"
  rb_expect "the page's check 1" "$(rb_docs_run check-rollout 'get job werft-migrate' >&2 && echo ok || echo failed)" ok
  rb_confirm "after the second upgrade" yes
  rb_expect "the page's check 2" "$(rb_docs_run check-ready 'svc/werft-api 13000:3000' >"$work/rb-ready" 2>&1 && echo ok || echo failed)" ok
  cat "$work/rb-ready"
  rb_since "after the second upgrade"
  rb_expect "the page's cut-turn commands" "$(rb_docs_run cut-turn 'logs job/werft-cut-turn-retry-since' >&2 && echo ok || echo failed)" ok
  open_api
  rb_stage_roles again
  rb_try "C2, waiting since the rolled back release, is answered and goes on" rb_again_c2
  rb_try "C1, made on the rolled back release, goes on" rb_again_c1
  rb_try "B1 goes on once it is opened again" rb_again_b1
  rb_try "B2 goes on once it is opened again" rb_again_b2
  rb_try "T2 goes on once it is opened again" rb_again_t2
  rb_try "T5 goes on once it is opened again" rb_again_t5
  rb_try "A1 goes on a second time" rb_again_a1
  rb_try "agents keep their public package downloads again" rb_packages_again
  rb_try "a follow-up in the same DM topic" rb_follow_again
  rb_cut "second upgrade" again_start
  rb_health "after the second upgrade" pg "$(rb_at again_end)"
  rb_ledger at-the-end
  rb_ledger_compare before-upgrade at-the-end
  pass

  step "DM turns through the rollback and the second upgrade"
  touch "$work/dm-stop"
  wait "$traffic_pid" || rb_problem "the DM sender stopped early"
  traffic_pid=""
  [ ! -e "$work/dm-failed" ] || rb_problem "$(cat "$work/dm-failed")"
  grep -E '"phase":"(rollback_before|rollback|rolled_back|again|upgraded_again|follow_after|follow_again)"' \
    "$work/dm-sent.jsonl" >"$work/dm-sent-rb.jsonl"
  mv "$work/dm-sent.jsonl" "$work/dm-sent-first.jsonl"
  mv "$work/dm-sent-rb.jsonl" "$work/dm-sent.jsonl"
  for _ in $(seq 1 30); do
    dm_turns >"$work/dm-turns.jsonl"
    jq -es 'all(.[]; (.turns | length > 0) and all(.turns[]; .state == "ended"))' "$work/dm-turns.jsonl" >/dev/null && break
    sleep 10
  done
  for phase in rollback_before rollback rolled_back again upgraded_again follow_after follow_again; do
    tally="$(tally_of "$phase")"
    echo "DM turns sent in the ${phase} phase: ${tally}"
    rb_expect "DMs of the ${phase} phase answered twice" "$(jq .answered_twice <<<"$tally")" 0
    # The guide: a call under way in a stopping proxy may be cut. Told, not judged.
    case "$phase" in rollback_before | rollback | again) continue ;; esac
    rb_expect "DMs of the ${phase} phase answered once" \
      "$(jq -r 'if .sent >= 1 and .answered_once == .sent and .answered_twice == 0 and .not_started == 0 then "yes" else "no" end' <<<"$tally")" yes
  done
  jq -c 'select((.turns | length) != 1 or .turns[0].decision != "reply")' "$work/dm-turns.jsonl"
  pass

  # The workflow keeps the evidence on this output.
  [ -z "${GITHUB_OUTPUT:-}" ] || echo "failed_turns=true" >>"$GITHUB_OUTPUT"
  rm -f "$STATE_DIR/rb-key" "$STATE_DIR/rb-key.approve"
}

# The apps' password of this run, counted in everything the Pods logged.
rb_secret_count() {
  local url pod
  url="$(k get secret werft -o 'jsonpath={.data.APP_DATABASE_URL}' | base64 -d)"
  url="${url#*werft_app:}"
  (umask 077; printf '%s\n' "${url%@*}" >"$work/rb-pattern")
  [ "$(wc -c <"$work/rb-pattern")" -ge 33 ] || rb_problem "the pattern to count is too short"
  for pod in $(k get pods -o name); do k logs "$pod" --all-containers 2>/dev/null || true; done >"$work/rb-all.log"
  echo "log lines searched: $(wc -l <"$work/rb-all.log" | tr -d ' ') of the Pods, and the scene's files"
  find "$work" -type f ! -name rb-pattern -print0 | xargs -0 cat | grep -cF -f "$work/rb-pattern" >"$work/rb-count" || true
  rb_expect "lines that hold the apps' database password" "$(cat "$work/rb-count")" 0
  rm -f "$work/rb-pattern"
}

rb_summary() {
  local count
  step "rollback scene summary"
  df -h / | tail -n 1
  local postgres_log="${rb_pg_log:-$work/postgres-follow.log}"
  [ -n "${rb_pg_log:-}" ] || rb_pg "at the end"
  rb_expect "postgres lines that say does not exist" "$(grep -cE '(ERROR|FATAL|PANIC):  .*does not exist' "$postgres_log" || true)" 0
  rb_expect "postgres lines that say deadlock detected" "$(grep -c 'deadlock detected' "$postgres_log" || true)" 0
  rb_expect "postgres lines of a violated check" "$(grep -c 'violates check constraint' "$postgres_log" || true)" 0
  rb_expect "postgres recovery lines" "$(grep -cE 'terminated by signal|all server processes terminated|recovery mode' "$postgres_log" || true)" 0
  rb_secret_count
  sudo -n dmesg 2>/dev/null | grep -iE 'out of memory|oom-kill|killed process' | tail -n 10 || echo "no kernel OOM lines"
  # In a file: a check inside rb_try runs in a subshell.
  touch "$work/rb-problems"
  count="$(grep -c . "$work/rb-problems" || true)"
  echo "CHECK rollback scene problems: ${count} (0)"
  if [ "${count}" -gt 0 ]; then
    sed "s/^/PROBLEM /" "$work/rb-problems"
    fail "${count} checks of the rollback scene did not hold"
  fi
  pass
}

# --- an installation that turned worker.vm.docker on without an image
rb_docker_policy='worker.vm.docker is off, so no Pod runs a docker container'
rb_docker_values() { jq -n --argjson on "$1" --arg image "${2:-}" '{worker: {vm: {runtimeClassName: "werft-vm-standin", docker: ({enabled: $on} + (if $image == "" then {} else {image: $image} end))}}}' >"$work/rb-docker.json"; }
# rb_docker_shape: the Pod the running scheduler would start for a docker session.
rb_docker_shape() {
  (
    eval "$(k get deploy "${fullname}-scheduler" -o json | jq -r '
      .spec.template.spec.containers[] | select(.name == "scheduler") | .env[]
      | select(has("value") and (.name | test("^[A-Z][A-Z0-9_]*$")))
      | "export \(.name)=\(.value | @sh)"')"
    cd "$root"
    bun packages/adapters/execution/kubernetes/src/docker-pod-shape.ts \
      --image "$PROBE_IMAGE" --proxy-address "$(k get service "${fullname}-egress-proxy" -o jsonpath='{.spec.clusterIP}')"
  ) | jq -c '.items[] | select(.kind == "Pod")' >"$work/rb-docker-pod.json"
  [ -s "$work/rb-docker-pod.json" ] || fail "no Pod shape was printed"
}
# rb_docker_ask <name> <wanted> [text]: whether the API server takes that Pod.
rb_docker_ask() {
  local out seen=admitted
  out="$(kubectl create --dry-run=server -o name -f "$work/rb-docker-pod.json" 2>&1)" || seen=refused
  echo "$1: $(cut -c1-500 <<<"$out")"
  rb_expect "$1: a Pod with a docker container" "$seen" "$2"
  [ -z "${3:-}" ] || rb_expect "$1: the refusal says why" "$(grep -qF "$3" <<<"$out" && echo yes || echo no)" yes
}
rb_docker_image() { jq -r '.spec.containers[] | select(.name == "docker") | .image' "$work/rb-docker-pod.json"; }
rb_state() {
  echo "revisions $(helm history "$RELEASE" --namespace "$NAMESPACE" -o json | jq -c '[.[] | [.revision, .status]]')"
  echo "migrations $(rb_migration_count)"
  echo "hooks $(k get jobs -o json | jq -c '[.items[].metadata | select(.name | test("session-archive|checkpoint-gc") | not) | [.name, .uid]] | sort')"
  rb_pods
  kubectl get validatingadmissionpolicies -o json | jq -c '[.items[].metadata | [.name, .generation]] | sort'
}
rb_docker_turn() {
  local sid
  sid="$(new_session "$(jq -nc --arg id "rb-docker-${rb_stage}" '{id: $id, steps: [], final: "docker scene answer"}')")"
  wait_turn "$sid" 1
  echo "a session ran its turn on $(pod_image "$sid")"
  pause_session "$sid"
}
rb_docker_s1() { wait_turn "$s1" 1; }
rb_docker_watch() {
  rb_probe_api &
  follow_pids="${follow_pids} $!"
  rb_watch_api &
  follow_pids="${follow_pids} $!"
}
# rb_docker_install: the release with docker values as they stand.
rb_docker_install() {
  jq -s '.[0] * .[1]' "$work/release-values.json" "$work/rb-docker.json" >"$work/rb-docker-install.json"
  helm upgrade "$RELEASE" "$CHART_PACKAGE" --namespace "$NAMESPACE" -f "$work/rb-docker-install.json" --wait --timeout 10m >/dev/null
  rb_rollout "docker values on ${FROM_RELEASE}"
}
rb_docker() {
  local namespace="${NAMESPACE}-docker" image="docker:29.10.2-dind@sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c"
  local said_so
  rb_docker_watch
  rb_pg "on the installed release"

  step "docker on, with no image named, on ${FROM_RELEASE}"
  kubectl apply -f - <<'YAML'
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: werft-vm-standin
handler: runc
YAML
  rb_docker_values true
  rb_docker_install
  open_api
  rb_docker_shape
  echo "the docker container's image: $(rb_docker_image)"
  rb_docker_ask "docker on, ${FROM_RELEASE}" admitted
  pass

  step "the target with those values stops before it changes the cluster"
  rb_docs_prepare "$work/rb-docker.json"
  # Pods of the release before still going away would read as a change.
  sleep 60
  rb_state >"$work/rb-state-before"
  rb_mark refused_start
  rb_expect "docker on and no image: the page's first command" "$(rb_docs_run refused 'deployed_values()' '> proxy-phase.json' >"$work/rb-refused.log" 2>&1 && echo went-through || echo refused)" refused
  grep -i 'error' "$work/rb-refused.log" | cut -c1-900 | head -n 5 || true
  for said_so in 'worker.vm.docker.enabled needs worker.vm.docker.image' 'Nothing was changed' 'Set worker.vm.docker.enabled=false' 'or name your own image by digest'; do
    rb_expect "the error says: ${said_so}" "$(grep -qF "$said_so" "$work/rb-refused.log" && echo yes || echo no)" yes
  done
  sleep 20
  rb_mark refused_end
  rb_state >"$work/rb-state-after"
  rb_expect "revisions, migrations, hooks, Pods and rules after it" "$(cmp -s "$work/rb-state-before" "$work/rb-state-after" && echo same || echo changed)" same
  diff "$work/rb-state-before" "$work/rb-state-after" || true
  cat "$work/rb-state-after"
  rb_away "the refused upgrade" refused_start refused_end
  rb_running "after the refusal" old
  rb_expect "Pods not ready or restarted" "$(rb_unhealthy)" 0
  rb_expect "S1's worker" "$(worker_pods "$s1")" "$worker_before"
  rb_stage=refused
  rb_try "a session runs on ${FROM_RELEASE} after the refusal" rb_docker_turn
  pass

  step "turned off, as the page says, and upgraded"
  rb_docker_values false
  rb_docs_prepare "$work/rb-docker.json"
  rb_upgrade ", docker off"
  rb_running "docker off" new
  open_api
  kubectl get namespace "$namespace" --show-labels
  rb_expect "the namespace is kept" "$(kubectl get namespace "$namespace" -o jsonpath='{.status.phase}')" Active
  rb_docker_ask "docker off" refused
  kubectl label namespace "$namespace" pod-security.kubernetes.io/enforce=privileged --overwrite
  # The account went with the setting and is refused for first. With one of that
  # name again, only the rule is left to refuse the Pod.
  kubectl -n "$namespace" create serviceaccount "${fullname}-worker"
  rb_docker_ask "docker off, privileged label and the account back" refused "$rb_docker_policy"
  kubectl -n "$namespace" delete serviceaccount "${fullname}-worker"
  rb_expect "S1's worker" "$(worker_pods "$s1")" "$worker_before"
  rb_stage=off
  rb_try "a session runs on the target, docker off" rb_docker_turn
  pass
  [ "$SCENE" != docker-off ] || return 0

  step "back to ${FROM_RELEASE}, where docker was on"
  rb_back "after docker off"
  rb_running "rolled back from docker off" old
  rb_expect "Pods not ready or restarted" "$(rb_unhealthy)" 0
  open_api
  rb_docker_shape
  rb_docker_ask "rolled back, docker on again" admitted
  rb_stage=back
  rb_try "a session runs on the rolled back release" rb_docker_turn
  pass

  step "an image named by digest, and upgraded"
  rb_docker_values true "$image"
  rb_docs_prepare "$work/rb-docker.json"
  rb_upgrade ", image named"
  rb_running "image named" new
  open_api
  rb_docker_shape
  rb_expect "the docker container's image" "$(rb_docker_image)" "$image"
  rb_docker_ask "image named" admitted
  rb_stage=named
  rb_try "a session runs on the target, image named" rb_docker_turn
  rb_back "after image named"
  rb_running "rolled back from image named" old
  open_api
  pass

  step "an image already named on ${FROM_RELEASE}: the same values go through"
  rb_docker_install
  rb_docs_prepare "$work/rb-docker.json"
  rb_upgrade ", image named before"
  rb_running "image named before" new
  open_api
  rb_expect "Pods not ready or restarted" "$(rb_unhealthy)" 0
  rb_expect "S1 waits on the same request" "$(rb_request "$s1")" "$request_before"
  rb_allow "$s1" "$request_before"
  rb_try "S1, waiting through every step, ends its turn" rb_docker_s1
  helm history "$RELEASE" --namespace "$NAMESPACE"
  rb_pg "every upgrade and rollback"
  rb_expect "postgres ERROR, FATAL, PANIC lines" "$rb_pg_errors" 0
  pass

  step "helm template, as GitOps draws it"
  rb_template '{"enabled": true}'
  rb_expect "template, on with no image" "$rb_drawn" refused
  cut -c1-900 "$work/rb-template.err"
  rb_expect "template says to empty and delete the namespace first" "$(grep -qF 'GitOps or helm template, first empties the docker namespace and deletes it' "$work/rb-template.err" && echo yes || echo no)" yes
  rb_template '{"enabled": false}'
  rb_expect "template, off" "$rb_drawn" drawn
  rb_expect "template, off: objects of the docker namespace or its rules" "$(rb_docker_objects | paste -sd, -)" ""
  rb_template "$(jq -nc --arg i "$image" '{enabled: true, image: $i}')"
  rb_expect "template, image by digest" "$rb_drawn" drawn
  echo "template, image by digest, draws: $(rb_docker_objects | paste -sd' ' -)"
  rb_template '{"enabled": true, "image": "docker:29.10.2-dind"}'
  echo "template, image by tag alone: ${rb_drawn}, $(cut -c1-300 "$work/rb-template.err")"
  helm template "$RELEASE" "$TARGET_CHART" --namespace "$NAMESPACE" -f "$work/release-values.json" >"$work/rb-template.yaml"
  rb_expect "template, never on: objects of the docker namespace or its rules" "$(rb_docker_objects | paste -sd, -)" ""
  pass
}
# rb_template <worker.vm.docker>: that render, in rb-template.yaml, or its error.
rb_template() {
  jq -n --argjson d "$1" '{worker: {vm: {runtimeClassName: "werft-vm-standin", docker: $d}}}' >"$work/rb-template.json"
  rb_drawn=drawn
  helm template "$RELEASE" "$TARGET_CHART" --namespace "$NAMESPACE" -f "$work/release-values.json" -f "$work/rb-template.json" \
    >"$work/rb-template.yaml" 2>"$work/rb-template.err" || rb_drawn=refused
}
rb_docker_objects() {
  yq -o=json -I=0 'select(. != null) | {"kind": .kind, "name": .metadata.name, "namespace": .metadata.namespace}' "$work/rb-template.yaml" |
    jq -r --arg n "${NAMESPACE}-docker" 'select(.namespace == $n or (.kind == "Namespace" and .name == $n) or (.name | test("docker"))) | "\(.kind)/\(.name)"' | sort -u
}

# --- sessions whose repository was attached under way
rb_attach_step='{"tool":"mcp__github__attach_repository","input":{"repository_id":"sample-app","wait_seconds":7}}'
# Asked twice: the second answers once the fetch is over.
# shellcheck disable=SC2016
rb_attach_work="$(jq -nc --argjson a "$rb_attach_step" --argjson b "$(rb_bash '{ git switch -c rb-work sample-app/main && echo "attached work" >work.txt && git add work.txt && git commit -qm "attached work"; } 2>&1; echo "committed=$?"; git branch -a; git remote -v')" '[$a, $a] + $b')"
# rb_attach_session <name> <steps>: its first turn takes those steps.
rb_attach_session() {
  local sid
  sid="$(post /v1/sessions "$(jq -nc --arg a "$KIND_AGENT_ID" --arg n "$1" --argjson s "$2" \
    '{agent_id: $a, message: ("GATE-SPEC " + ({id: "rb-\($n)", steps: $s, final: "\($n) first answer"} | tojson))}')" | jq -r .session_id)"
  rb_settle "$sid" >&2
  wait_turn "$sid" 1
  echo "$sid"
}
rb_attached_columns() {
  rb_sql "select 'attached ' || coalesce(array_to_string(remote_base_attached, ','), 'null') || ' of ' || count(*) over () || ' checkpoints' from checkpoints where session_id = '$1' order by created_at desc limit 1"
}
rb_attached_rows() { rb_sql "select md5(string_agg(c::text, ';' order by c::text)) from checkpoints c where session_id = '${rb_x}'"; }
# The stage is in the last line, so an earlier look is not taken for this one.
rb_attached_look() { rb_bash "git log --format=%s -n 1; cat work.txt; git branch --show-current; git status --porcelain; echo look-${rb_stage}"; }
rb_attached_seen() { said "$1" 'attached work\\nattached work\\nrb-work\\nlook-'"${rb_stage}"; }
rb_attached_next() {
  rb_next "$rb_x" "$1" "X answer ${rb_stage}" "X first answer" "$(rb_attached_look)"
  rb_attached_seen "$rb_x"
}
rb_attached_target() {
  rb_resume "$rb_x" "$(rb_checkpoint "$rb_x")"
  rb_attached_next 2
  rb_pause "$rb_x"
}
# W attached and committed on the release; its history is in its checkpoint.
rb_attached_before() {
  rb_resume "$rb_w" "$(rb_checkpoint "$rb_w")"
  rb_next "$rb_w" next "W answer ${rb_stage}" "W first answer" "$(rb_attached_look)"
  rb_attached_seen "$rb_w"
  rb_pause "$rb_w"
}
rb_attached_only() {
  rb_resume "$rb_y" "$(rb_checkpoint "$rb_y")"
  rb_next "$rb_y" next "Y answer ${rb_stage}" "Y first answer"
  rb_pause "$rb_y"
}
rb_attached_again() {
  local decided
  decided="$(post "/v1/sessions/${rb_x}/recovery-decisions" "$(jq -nc --argjson r "$(get "/v1/sessions/${rb_x}" | jq .revision)" '{expected_revision: $r, reason: "upgraded again", decision: "retry_restore"}')")"
  echo "retry_restore: $(jq -c . <<<"$decided" | cut -c1-300)"
  rb_settle "$rb_x"
  rb_attached_next next
  rb_on_target "$rb_x"
  rb_pause "$rb_x"
}
rb_attached() {
  local settings before _
  # said <sid> <text>: a tool's answer in the session's events holds it.
  said() {
    local _
    for _ in $(seq 1 10); do
      curl -sSN --max-time 6 "http://127.0.0.1:${API_PORT}/v1/sessions/$1/events" -H @"$auth" 2>/dev/null >"$work/said" || true
      grep -oE -m 1 "$2" "$work/said" | sed -n 1p | cut -c1-300 | grep . && return 0
    done
    echo "what the session $1 did:"
    grep -E 'tool_use|tool_result|tool' "$work/said" | cut -c1-1500 | tail -n 12
    fail "session $1 never said '$2'"
  }
  rb_docker_watch
  rb_pg "on the installed release"
  step "a session that attached a repository on ${FROM_RELEASE}"
  rb_allow "$s1" "$request_before"
  wait_turn "$s1" 1
  pause_session "$s1"
  settings="$(console GET "/v1/agents/${KIND_AGENT_ID}/github")"
  jq -c '{enabled, settings_revision, github, repositories: .options.repositories}' <<<"$settings"
  console PUT "/v1/agents/${KIND_AGENT_ID}/github/settings" "$(jq -c '{expected_revision: .settings_revision, settings: {repositories: ["sample-app"], features: {workflows: false, actions: false, checks: false, issues: false, review: false}, actions_allow: []}}' <<<"$settings")"
  rb_w="$(rb_attach_session W "$rb_attach_work")"
  said "$rb_w" 'committed=0'
  rb_pause "$rb_w"
  pass

  step "upgrade by the page"
  rb_docs_prepare
  rb_upgrade ""
  rb_running "after the upgrade" new
  open_api
  pass

  step "sessions that attach a repository under way, on the target"
  rb_x="$(rb_attach_session X "$rb_attach_work")"
  said "$rb_x" 'committed=0'
  rb_pause "$rb_x"
  rb_y="$(rb_attach_session Y "[${rb_attach_step}, ${rb_attach_step}]")"
  rb_pause "$rb_y"
  echo "X, a branch and a commit: $(rb_attached_columns "$rb_x")"
  echo "Y, attached and no more: $(rb_attached_columns "$rb_y")"
  rb_expect "X's checkpoint leaves the attached history to the repository" "$(rb_attached_columns "$rb_x" | grep -q 'attached sample-app' && echo yes || echo no)" yes
  rb_stage=target
  rb_try "X goes on, on the target" rb_attached_target
  rb_try "Y goes on, on the target" rb_attached_only
  rb_try "W, attached before the upgrade, goes on" rb_attached_before
  echo "W: $(rb_attached_columns "$rb_w")"
  echo "X: $(rb_attached_columns "$rb_x")"
  echo "Y: $(rb_attached_columns "$rb_y")"
  pass

  step "rolled back to ${FROM_RELEASE}"
  before="$(rb_attached_rows)"
  rb_back "attached"
  rb_running "after the rollback" old
  open_api
  rb_stage=back
  rb_try "Y, attached and no more, goes on" rb_attached_only
  post "/v1/sessions/${rb_x}/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/${rb_x}" | jq .revision)" '{expected_revision: $r}')" | cut -c1-300 || true
  post "/v1/sessions/${rb_x}/messages" "$(jq -nc '{message: ("GATE-SPEC " + ({id: "rb-x-back", steps: [], final: "X answer back"} | tojson))}')" | cut -c1-300 || true
  for _ in $(seq 1 120); do
    [ "$(get "/v1/sessions/${rb_x}" | jq -r .status)" != recovery_required ] || break
    [ "$(rb_turns "$rb_x" | jq 'map(select(.status == "completed")) | length')" -lt 3 ] || break
    sleep 5
  done
  echo "X on ${FROM_RELEASE}: $(rb_status "$rb_x"), turns $(rb_turns "$rb_x")"
  get "/v1/sessions/${rb_x}" | jq -c '{status, attention, recovery, last_error}' | cut -c1-800
  rb_expect "X, a branch in the attached repository, on ${FROM_RELEASE}" "$(get "/v1/sessions/${rb_x}" | jq -r .status)" recovery_required
  rb_expect "X's checkpoint rows" "$([ "$before" = "$(rb_attached_rows)" ] && echo same || echo changed)" same
  rb_health "attached, rolled back"
  pass

  step "upgraded again"
  rb_docs_prepare
  rb_upgrade " again"
  open_api
  echo "X on the target again, before the decision: $(rb_status "$rb_x")"
  rb_stage=again
  rb_try "X goes on once the restore is tried again" rb_attached_again
  rb_try "Y goes on" rb_attached_only
  rb_pg "every upgrade and rollback"
  rb_expect "postgres ERROR, FATAL, PANIC lines" "$rb_pg_errors" 0
  pass
}
