# shellcheck shell=bash
# shellcheck disable=SC2154 # the variables of upgrade.sh, which sources this
# What the page has an operator look at in the database before this release and
# before the way back, values the chart no longer reads, two agents on one bot
# token, and outputs deleted before the way back.
# Sourced by upgrade.sh after rollback-scene.sh.

# sc_page_sql <text>: the first sql block of the single-server page that holds it.
sc_page_sql() {
  RB_MARK="$1" awk '
    /^```sql$/ { inb = 1; buf = ""; next }
    inb && /^```$/ { inb = 0; if (index(buf, ENVIRON["RB_MARK"])) { printf "%s", buf; found = 1; exit } next }
    inb { buf = buf $0 "\n" }
    END { if (!found) exit 1 }' "$root/apps/docs/content/docs/run-server/self-hosting/upgrade-compose.mdx"
}
# sc_ask <name> <mark>: one psql command of the page, its lines in sc_said.
sc_ask() {
  rb_expect "the page's ${1}" "$(rb_docs_run "$1" "$2" >"$work/sc-${1}" 2>&1 && echo ok || echo failed)" ok
  cat "$work/sc-${1}"
  sc_said="$(sed -n '/^---$/,$p' "$work/sc-${1}" | sed 1d | cut -d' ' -f2-)"
}
sc_migrations_wanted() { find "$root/packages/db/migrations" -name '*.sql' | wc -l | tr -d ' '; }
sc_turn() {
  local sid
  sid="$(new_session "$(jq -nc --arg id "sc-${rb_stage}" '{id: $id, steps: [], final: "scene answer"}')")"
  wait_turn "$sid" 1
  rb_next "$sid" 2 "second ${rb_stage}" "scene answer"
  pause_session "$sid"
}
# sc_sweep <when>: every GET of the api's own document that names no id but the
# agent's, asked as the owner; none may fail on the server's side.
sc_sweep() {
  local path code bad=0 asked=0
  curl -sS "http://127.0.0.1:${API_PORT}/v1/openapi.json" |
    jq -r '.paths as $p | $p | keys[] | select($p[.].get)' | sort -u >"$work/sc-paths"
  while read -r path; do
    case "$path" in */events | */stream | */export* | */logout*) continue ;; esac
    path="${path//\/v1\/agents\/\{id\}//v1/agents/${KIND_AGENT_ID}}"
    path="${path//\/v1\/agents\/\{agent_id\}//v1/agents/${KIND_AGENT_ID}}"
    case "$path" in *"{"*) continue ;; esac
    code="$(curl -sS -o "$work/sc-answer" -w '%{http_code}' --max-time 15 -H @"${auth}.approve" "http://127.0.0.1:${API_PORT}${path}" </dev/null || true)"
    asked=$((asked + 1))
    case "$code" in 5* | 000) bad=$((bad + 1)); echo "GET ${path}: ${code} $(head -c 200 "$work/sc-answer")" ;; esac
  done <"$work/sc-paths"
  rb_expect "$1: more than 40 GETs were asked (${asked})" "$([ "$asked" -gt 40 ] && echo yes || echo no)" yes
  rb_expect "$1: GETs answered 5xx" "$bad" 0
}
sc_settings() {
  local github
  console PATCH "/v1/agents/${KIND_AGENT_ID}" "$(jq -nc --arg d "set at ${rb_stage}" '{description: $d}')" >/dev/null
  github="$(console GET "/v1/agents/${KIND_AGENT_ID}/github")"
  # The newer release's request names no issues.
  console PUT "/v1/agents/${KIND_AGENT_ID}/github/settings" "$(jq -c --arg s "$rb_stage" '{expected_revision: .settings_revision, settings: {repositories: ["sample-app"], features: ({workflows: false, actions: false, checks: false, review: false} + (if $s == "target" or $s == "again" then {} else {issues: false} end)), actions_allow: []}}' <<<"$github")" >/dev/null
  echo "the agent's description and GitHub settings were saved"
}

sc_lines() { paste -sd' ' - <<<"$sc_said"; }
# sc_statement <name> <mark>: an sql block of the single-server page, with psql
# as the page calls it.
sc_statement() {
  local out
  sc_page_sql "$2" >"$work/docs/$1.sql"
  cat "$work/docs/$1.sql"
  out="$(psql "$DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1 -f "$work/docs/$1.sql" 2>&1)" || rb_problem "the page's statement $1 failed"
  sc_said="$out"
  echo "$1: ${out:-no rows}"
}
sc_open_database() {
  local port=$((API_PORT + 7)) url
  kubectl -n "$NAMESPACE" port-forward --address 127.0.0.1 svc/postgres "${port}:5432" >"$work/sc-forward.log" 2>&1 &
  follow_pids="${follow_pids} $!"
  sleep 3
  # From the Secret, in the environment alone: the page's text names its place.
  url="$(k get secret werft -o 'jsonpath={.data.DATABASE_URL}' | base64 -d)"
  echo "::add-mask::$url"
  export DATABASE_URL="${url/@postgres:5432/@127.0.0.1:${port}}"
  echo "::add-mask::$DATABASE_URL"
}
# The names the page's table lists, each with a value of an owner's own.
sc_retired='{"queue_slot_hold_sec":60,"queue_long_turn_sec":600,"workspace_gc_min_age_sec":86400,"event_replay_batch_bytes":524288,"trace_ingest_request_bytes":1048576,"trace_ingest_bytes_per_minute":16777216,"slack_input_hold_sec":1800,"slack_task_reply_wait_sec":45,"slack_channel_kind_check_utc_minute":300,"session_archive_after_days":90,"session_archive_dry_run":true}'
sc_retired_shown() {
  console GET /v1/installation-config | jq -cS --argjson w "$sc_retired" '. as $c | $w | with_entries(.key as $n | .value = (if $c | has($n) then $c[$n].value else "gone" end))'
}
# What the chart no longer reads, as an installation's file may still hold it.
sc_left_values() {
  jq '. * {config: {authMode: "api-key", egress: {packagesRedirectAllowlist: "example.com:443"}}, api: {workspaceEnforce: true},
    worker: {idleTimeoutSeconds: 300, workspace: {gcMinAgeSec: 7200}}, checkpointGc: {dryRun: true},
    sessionArchive: {afterDays: 60, dryRun: true}, networkPolicy: {worker: {allowDirectGateway: true}}}' \
    "$work/release-values.json" >"$work/sc-values.json"
  mv "$work/sc-values.json" "$work/release-values.json"
  helm upgrade "$RELEASE" "$CHART_PACKAGE" --namespace "$NAMESPACE" -f "$work/release-values.json" --wait --timeout 10m >/dev/null
  rb_rollout "the values on ${FROM_RELEASE}"
}
sc_policies() { kubectl get networkpolicies -A -o json | jq -cS '[.items[] | select(.metadata.name | test("worker")) | {name: .metadata.name, egress: [.spec.egress[]? | [.to[]?.podSelector.matchLabels["app.kubernetes.io/component"] // "-"]]}]'; }

sc_outputs_made() {
  local days
  days="$(console POST "/v1/workspaces/${sc_workspace}/output-retention" '{"output_retention_days":7}')"
  echo "output retention: $(jq -c '{output_retention_days}' <<<"$days")"
  sc_out="$(new_session "$(jq -nc --argjson s "$(rb_bash 'mkdir -p out && echo report-one >out/report.md && echo notes-one >notes.txt && echo made')" '{id: "sc-out", steps: $s, final: "OUT first answer"}')")"
  rb_settle "$sc_out"
  rb_next "$sc_out" 2 "OUT second answer" "OUT first answer"
  sc_plain="$(new_session '{"id":"sc-plain","steps":[],"final":"PLAIN first answer"}')"
  wait_turn "$sc_plain" 1
  rb_pause "$sc_out"
  rb_pause "$sc_plain"
  rb_sql "select 'ends kept: ' || count(*) from checkpoint_output_expiries where session_id = '${sc_out}'"
}
# sc_expiries <name>: the page's look for sessions with deleted outputs.
sc_expiries() {
  rb_expect "the page's look for deleted outputs, $1" "$(rb_docs_run "expiries-$1" 'FROM checkpoint_output_expiries WHERE deleted_at IS NOT NULL' >"$work/sc-expiries" 2>&1 && echo ok || echo failed)" ok
  cat "$work/sc-expiries"
  sc_said="$(sed -n '/^---$/,$p' "$work/sc-expiries" | sed 1d | cut -d' ' -f2-)"
}
sc_outputs_deleted() {
  rb_sql "update checkpoint_output_expiries set expires_at = now() - interval '1 day' where session_id = '${sc_out}'"
  console PATCH /v1/installation-config '{"checkpoint_gc_dry_run":false}' >/dev/null
  k create job sc-gc --from="cronjob/${fullname}-checkpoint-gc"
  k wait --for=condition=complete job/sc-gc --timeout=300s || fail "the collection job did not complete: $(k logs job/sc-gc | tail -n 5)"
  k logs job/sc-gc | tail -n 4 | cut -c1-600
  rb_sql "select 'deleted ' || count(*) filter (where deleted_at is not null) || ', purged ' || count(*) filter (where purged_at is not null) from checkpoint_output_expiries where session_id = '${sc_out}'"
}
# sc_kept_state: where both sessions stand, and what they are saved at.
sc_kept_state() {
  rb_sql "select string_agg(x, ' ') from (select admission_state::text || '/' || checkpoint_revision::text || '/' || (select count(*) from checkpoints c where c.session_id = s.id and c.collected_at is null) || '/' || (select count(*) from turns t where t.session_id = s.id) as x from sessions s where id in ('${sc_out}', '${sc_plain}') order by created_at) q"
}
sc_refused_while_stopped() {
  local sid answer
  for sid in "$sc_out" "$sc_plain"; do
    answer="$(post "/v1/sessions/${sid}/resume" "$(jq -nc --argjson r "$(get "/v1/sessions/${sid}" | jq .revision)" '{expected_revision: $r}')" 2>/dev/null || true)"
    rb_expect "stopped, ${sid}: resume" "$(jq -r '"\(.error.code) \(.error.details.reason_code)"' <<<"$answer")" "FORBIDDEN workspace_stopped"
    answer="$(post "/v1/sessions/${sid}/messages" '{"message":"GATE-SPEC {\"id\":\"sc-stopped\",\"steps\":[],\"final\":\"stopped\"}"}' 2>/dev/null || true)"
    rb_expect "stopped, ${sid}: a message" "$(jq -r 'if .error then "refused" else "taken" end' <<<"$answer")" refused
  done
}
sc_outputs_go_on() {
  local name sid
  for name in OUT PLAIN; do
    sid="$sc_out"
    [ "$name" = OUT ] || sid="$sc_plain"
    rb_resume "$sid" "$(rb_checkpoint "$sid")"
    rb_next "$sid" next "${name} last answer" "$([ "$name" = OUT ] && echo "OUT second answer" || echo "PLAIN first answer")" "$(rb_bash "echo kept=\$(cat notes.txt 2>/dev/null)-")"
    [ "$name" = PLAIN ] || rb_expect "OUT: its other file" "$(rb_sql "select count(*) > 0 from events where session_id = '${sid}' and (payload::text || coalesce(neutral::text, '')) like '%kept=notes-one-%'")" t
    pause_session "$sid"
  done
}

sc_database() {
  local pods revision before verdict first second stopped kept
  rb_docker_watch
  rb_pg "on the installed release"
  rb_allow "$s1" "$request_before"
  wait_turn "$s1" 1
  pause_session "$s1"
  sc_open_database
  psql --version
  rb_docs_prepare
  sc_workspace="$(console GET /v1/agents | jq -r '.items[0].workspace_id')"

  step "the page's statements, where there is nothing to find"
  sc_statement retired-empty 'FROM installation_config'
  rb_expect "saved values of settings that go, none saved" "$(grep -cE '^(queue_|workspace_gc|event_replay|trace_|slack_|session_archive)' <<<"$sc_said" || true)" 0
  sc_page_sql 'dense_rank() OVER (ORDER BY i.workspace_id, i.credential_ref)' >"$work/docs/shared-slack.sql"
  sc_ask shared-empty '-f shared-slack.sql'
  rb_expect "shared-slack.sql, no token shared" "$(tail -n 1 <<<"$sc_said")" "(0 rows)"
  sc_statement packages-empty "purpose = 'github_packages_token'"
  rb_expect "GitHub Packages tokens, none" "$sc_said" 0
  rb_pg "the page's statements"
  rb_expect "postgres ERROR, FATAL, PANIC lines of them" "$rb_pg_errors" 0
  pass

  step "the same with something to find"
  sc_left_values
  open_api
  for kept in $(jq -r 'keys[]' <<<"$sc_retired"); do
    console PATCH /v1/installation-config "$(jq -c --arg k "$kept" '{($k): .[$k]}' <<<"$sc_retired")" >/dev/null || rb_problem "${kept} was not saved on ${FROM_RELEASE}"
  done
  sc_statement retired 'FROM installation_config'
  rb_expect "saved values the page's statement shows" "$(grep -c '|' <<<"$sc_said" || true)" 11
  first="$KIND_AGENT_ID"
  second="$(console GET /v1/agents | jq -r '[.items[] | select(.slug | endswith("-norepo"))][0].id')"
  # Rows the console would not make, as an older installation may hold them:
  # one binding, two agents. No such token exists.
  k exec -i deploy/postgres -- psql -U postgres -d sessions -v ON_ERROR_STOP=1 -q <<EOF
insert into slack_installations (id, workspace_id, app_id, team_id, bot_user_id, status, verified_at)
  select x.id::uuid, a.workspace_id, x.app, 'T0VLTEAM', x.bot, 'verified', now() from agents a,
    (values ('00000000-0000-4000-8000-0000000000a1', 'A0VLONE', 'U0VLONE'), ('00000000-0000-4000-8000-0000000000a2', 'A0VLTWO', 'U0VLTWO')) x(id, app, bot) where a.id = '${first}';
insert into agent_identities (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref, created_by)
  select x.id::uuid, a.workspace_id, a.id, 'slack_bot', x.install::uuid, x.bot, 'vl-shared-bot', (select min(user_id::text)::uuid from memberships where role = 'owner')
  from (values ('00000000-0000-4000-8000-0000000000b1', '${first}', '00000000-0000-4000-8000-0000000000a1', 'U0VLONE'), ('00000000-0000-4000-8000-0000000000b2', '${second}', '00000000-0000-4000-8000-0000000000a2', 'U0VLTWO')) x(id, agent, install, bot) join agents a on a.id = x.agent::uuid;
insert into credential_bindings (id, workspace_id, credential_ref, target, target_id, bound_by)
  select gen_random_uuid(), workspace_id, credential_ref, 'agent_identity', id, created_by from agent_identities where id = '00000000-0000-4000-8000-0000000000b1';
insert into secret_values (id, workspace_id, owner_ref, purpose, secret_version, key_version, nonce, ciphertext, last4)
  select gen_random_uuid(), workspace_id, 'vl:packages', 'github_packages_token', 1, 1, '\\x00', '\\x00', 'none' from agents where id = '${first}';
EOF
  sc_ask shared '-f shared-slack.sql'
  rb_expect "shared-slack.sql names both agents" "$(grep -cE "$first|$second" <<<"$sc_said" || true)" 2
  rb_expect "shared-slack.sql names the token" "$(grep -c 'vl-shared-bot' <<<"$sc_said" || true)" 0
  sc_statement packages "purpose = 'github_packages_token'"
  rb_expect "GitHub Packages tokens, one" "$sc_said" 1
  echo "worker policies on ${FROM_RELEASE}: $(sc_policies)"
  pass

  step "upgraded with the token shared"
  rb_docs_prepare
  sc_page_sql 'dense_rank() OVER (ORDER BY i.workspace_id, i.credential_ref)' >"$work/docs/shared-slack.sql"
  rb_phase_proxy ", token shared"
  open_api
  revision="$(rb_deployed_revision)"
  # Pods of the release before still going away would read as a change.
  sleep 60
  pods="$(rb_pods)"
  before="$(rb_migration_count) $(rb_sql 'select count(*) from installation_config') $(rb_sql "select count(*) from secret_values")"
  rb_mark refused_start
  rb_expect "the page's control phase with a token shared" "$(rb_docs_run control-held 'deployed_values()' '-f control-phase.json' >"$work/sc-held.log" 2>&1 && echo went through || echo stopped)" stopped
  rb_mark refused_end
  sed -n '/^---$/,$p' "$work/sc-held.log" | cut -c1-500 | tail -n 8
  k logs "job/${fullname}-migrate" --tail=60 >"$work/sc-migrate.log" 2>&1 || true
  grep -F 'Refusing to migrate' "$work/sc-migrate.log" | cut -c1-900 | head -n 2 || tail -n 10 "$work/sc-migrate.log" | cut -c1-500
  rb_expect "the migrate Job says nothing was changed" "$(grep -qF 'Refusing to migrate, nothing was changed' "$work/sc-migrate.log" && echo yes || echo no)" yes
  for kept in "$first" "$second"; do
    rb_expect "the migrate Job tells the agent ${kept}" "$(grep -cE "$kept|$(rb_sql "select name from agents where id = '${kept}'")" "$work/sc-migrate.log" | awk '{print ($1 > 0) ? "yes" : "no"}')" yes
  done
  rb_expect "migrations, saved settings and secrets" "$(rb_migration_count) $(rb_sql 'select count(*) from installation_config') $(rb_sql "select count(*) from secret_values")" "$before"
  rb_expect "the deployed revision" "$(rb_deployed_revision)" "$revision"
  rb_expect "the Pods as they were" "$([ "$(rb_pods)" = "$pods" ] && echo same || echo changed)" same
  rb_expect "Pods not ready or restarted" "$(rb_unhealthy)" 0
  rb_expect "the api's image" "$(image_of api)" "$old_api"
  rb_away "the stopped upgrade" refused_start refused_end
  rb_pg "the stopped upgrade"
  rb_expect "postgres ERROR, FATAL, PANIC lines of it" "$rb_pg_errors" 0
  open_api
  rb_stage=held
  rb_try "a session runs on ${FROM_RELEASE} after it" sc_turn
  rb_try "settings are saved on ${FROM_RELEASE} after it" sc_settings
  sc_sweep "${FROM_RELEASE} after the stopped upgrade"
  pass

  step "one unlinked as the page says, and the same commands again"
  echo "unlinked: $(console DELETE "/v1/agents/${second}/identities/00000000-0000-4000-8000-0000000000b2" | cut -c1-300)"
  sc_ask shared-gone '-f shared-slack.sql'
  rb_expect "shared-slack.sql, one left" "$(tail -n 1 <<<"$sc_said")" "(0 rows)"
  rb_phase_proxy ", again"
  rb_phase_control ", again"
  verdict="$(k logs "job/${fullname}-upgrade-check" | jq -cR 'fromjson? | select(.verdict)')"
  echo "upgrade-check: ${verdict}"
  rb_expect "retired_settings of the upgrade-check Job" "$(jq -c '[.retired_settings[]?.setting] | sort' <<<"$verdict")" "$(jq -c 'del(.session_archive_dry_run) | keys' <<<"$sc_retired")"
  rb_expect "GitHub Packages tokens after the migrate Job" "$(rb_sql "select count(*) from secret_values where purpose = 'github_packages_token'")" 0
  rb_phase_workers ", again"
  rb_running "after the upgrade" new
  rb_expect "applied migrations" "$(rb_migration_count)" "$(sc_migrations_wanted)"
  echo "worker policies on the target: $(sc_policies)"
  open_api
  echo "the settings on the target: $(sc_retired_shown)"
  rb_expect "session_archiving" "$(console GET /v1/installation-config | jq -c .session_archiving.value)" '{"mode":"count","after_days":90}'
  rb_stage=target
  rb_try "a session runs on the target" sc_turn
  rb_try "settings are saved on the target" sc_settings
  sc_sweep "the target"
  rb_health "on the target" pg "$(rb_at refused_end)"
  pass

  step "outputs deleted, and every agent stopped as the page says"
  sc_expiries none
  rb_expect "sessions with deleted outputs, none" "$(sc_lines)" ""
  sc_outputs_made
  sc_outputs_deleted
  sc_expiries one
  rb_expect "sessions with deleted outputs" "$(sc_lines)" "$sc_out"
  kept="$(sc_kept_state)"
  echo "the two sessions: ${kept}"
  stopped="$(console POST "/v1/workspaces/${sc_workspace}/emergency-stop" '{"reason":"going back to an older release"}')"
  echo "emergency stop: $(jq -c '{stopped}' <<<"$stopped")"
  rb_expect "the page's command before the rollback" "$(rb_docs_run older '--before-older-release' >"$work/sc-older" 2>&1 && echo ok || echo failed)" ok
  tail -n 1 "$work/sc-older"
  pass

  step "back to ${FROM_RELEASE}"
  rb_back "database"
  rb_running "after the rollback" old
  open_api
  echo "the settings on the rolled back release: $(sc_retired_shown)"
  rb_expect "the nine settings on the rolled back release" "$(sc_retired_shown | jq -cS 'del(.session_archive_after_days, .session_archive_dry_run)')" "$(jq -cS 'del(.session_archive_after_days, .session_archive_dry_run)' <<<"$sc_retired")"
  rb_expect "the archive settings on the rolled back release" "$(sc_retired_shown | jq -c '[.session_archive_after_days, .session_archive_dry_run]')" '[180,true]'
  rb_try "nothing goes on while it is stopped" sc_refused_while_stopped
  sleep 120
  rb_expect "the two sessions while rolled back" "$(sc_kept_state)" "$kept"
  sc_sweep "the rolled back release"
  rb_health "on the rolled back release" pg
  pass

  step "up again, and turned on again"
  rb_docs_prepare
  rb_upgrade ", last"
  rb_running "after the last upgrade" new
  rb_since "after the last upgrade"
  open_api
  rb_expect "session_archiving, as it was chosen" "$(console GET /v1/installation-config | jq -c .session_archiving.value)" '{"mode":"count","after_days":90}'
  rb_expect "the two sessions once up again" "$(sc_kept_state)" "$kept"
  console POST "/v1/workspaces/${sc_workspace}/reenable" '{"reason":"upgraded again"}' >/dev/null
  rb_try "both go on from where they were" sc_outputs_go_on
  rb_stage=again
  rb_try "a session runs after the last upgrade" sc_turn
  rb_try "settings are saved after the last upgrade" sc_settings
  rb_pg "the way back and up"
  rb_expect "postgres ERROR, FATAL, PANIC lines of the way back and up" "$rb_pg_errors" 0
  unset DATABASE_URL
  pass
}
