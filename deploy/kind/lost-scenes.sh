# shellcheck shell=bash
# Sourced by lost-objects.sh after its helpers: the page's lines for a bucket
# that lost its objects, each once, with what must not change. SCENE lost-quick
# has the bucket empty already, and goes from the page's delete straight on to
# its two commands; lost takes the minutes a reader may.
decide() { # name decision [turn]
  local sid="${S[$1]}"
  api POST "/v1/sessions/$sid/recovery-decisions" "$(jq -nc --arg d "$2" --arg t "${3:-}" --argjson r "$(rev "$sid")" '{decision: $d, expected_revision: $r, reason: "t"} + (if $t == "" then {} else {target_turn_id: $t} end)')" | cut -c1-400
}
rows() { # name: its workers, as the database and the cluster have them
  psqlq <<SQL
SELECT 'execution ' || coalesce(desired_state, '-') || '/' || coalesce(observed_state, '-') || ' ' || created_at FROM executions WHERE session_id = '${S[$1]}' ORDER BY created_at;
SELECT 'turn ' || sequence || ' ' || status || ' ' || coalesce(terminal_reason, '-') FROM turns WHERE session_id = '${S[$1]}' ORDER BY sequence;
SQL
  kubectl -n werft-workers get pods -l "werft.session-id=${S[$1]}" --no-headers 2>&1
}
admission() { psqlq <<<"SELECT admission_state FROM sessions WHERE id = '${S[$1]}'"; }
last_turn() { psqlq <<<"SELECT max(sequence) FROM turns WHERE session_id = '${S[$1]}'"; }

wait_words='The previous execution has not been confirmed gone; decide once its termination is observed'

step "the chart and the images"
check "chart sha256" "$(sha256sum "$CHART_PACKAGE" | cut -d' ' -f1)" "$WANT_CHART_SHA256"
check "running image, reconciler" "$(k get pods -l app.kubernetes.io/component=reconciler -o json | jq -r '[.items[].status.containerStatuses[].imageID | sub(".*@"; "")] | unique | join(",")')" "$WANT_CONTROL_HOST"
check "lines of the page" "${#lines[@]}" 8
check "the page's worker namespace" "$(kind_worker_namespace)" werft-workers
pass

step "three sessions, one of them at work"
add idle "$(create "$(spec idle-1 0)")"; wait_turn "${S[idle]}" 1
add closed "$(create "$(spec closed-1 0)")"; wait_turn "${S[closed]}" 1
echo "closed: $(api POST "/v1/sessions/${S[closed]}/close" "$(jq -nc --argjson r "$(rev "${S[closed]}")" '{expected_revision: $r}')" | cut -c1-200)"
add busy "$(create "$(spec busy-1 0)")"; wait_turn "${S[busy]}" 1
say "${S[busy]}" "$(spec busy-2 150000)"
sleep 30
workers
pass

step "the api and the scheduler down and the workers gone, as the page says"
[ "$SCENE" != lost-quick ] || wipe_bucket
down
deleted_at=$SECONDS
[ "$SCENE" = lost-quick ] || sleep 90
versions
saved() { state | awk -F'|' '{print $1 "|" $5 "|" $7}'; }
state
saved >"$STATE_DIR/state.before"
pass

if [ "$SCENE" != lost-quick ]; then
step "with objects left in the bucket"
run_line "${lines[5]//<bucket>/claude-sessions}"
check "objects left: it stops" "$([ "$code" != 0 ] && echo yes || echo no)" yes
check "objects left: what it says" "$(grep -c 'still holds object versions' <<<"$said")" 1
saved >"$STATE_DIR/state.now"
check "objects left: sessions and checkpoints" "$(cmp -s "$STATE_DIR/state.before" "$STATE_DIR/state.now" && echo same || echo changed)" same
pass

wipe_bucket
fi
step "an empty bucket, with no name given and with another one"
dump "$STATE_DIR/dump.before"
run_line "${lines[4]}"
bucket="$(sed -n 's/.*Checkpoint bucket \([^ ]*\) is .*/\1/p' <<<"$said" | head -n 1)"
check "no name: the bucket it shows" "$bucket" claude-sessions
check "no name: nothing was changed" "$(grep -c 'Nothing was changed' <<<"$said")" 1
run_line "${lines[5]//<bucket>/another-bucket}"
check "another name: what it says" "$(grep -cE 'The checkpoint bucket is .*, not .*' <<<"$said")" 1
check "another name: it stops" "$([ "$code" != 0 ] && echo yes || echo no)" yes
dump "$STATE_DIR/dump.now"
changed "no name and another name" "$STATE_DIR/dump.before" "$STATE_DIR/dump.now"
saved >"$STATE_DIR/state.now"
check "no name, another name: sessions and checkpoints" "$(cmp -s "$STATE_DIR/state.before" "$STATE_DIR/state.now" && echo same || echo changed)" same
pass

step "given up with the name it showed"
rows busy
echo "the page's delete was $((SECONDS - deleted_at)) s ago"
run_line "${lines[5]//<bucket>/$bucket}"
check "given up: exit code" "$code" 0
for n in idle busy; do check "given up: $n" "$(grep -c "recovery_required ${S[$n]}" <<<"$said")" 1; done
check "given up: the closed one" "$(grep -c "recovery_required ${S[closed]}" <<<"$said")" 0
state
rows busy
for n in idle busy; do check "$n waits" "$(admission "$n")" recovery_required; done
pass

step "the api and the scheduler back, and start_fresh once"
up
# The one that was at work first: the sooner, the less is settled of it.
for n in busy idle; do
  answer="$(decide "$n" start_fresh)"
  echo "$n start_fresh: $answer"
  if grep -q 'abandon or confirm it' <<<"$answer"; then
    turn="$(get "/v1/sessions/${S[$n]}/turns/$(last_turn "$n")" | jq -r .turn_id)"
    echo "$n abandon: $(decide "$n" abandon "$turn")"
    answer="$(decide "$n" start_fresh)"
    echo "$n start_fresh: $answer"
  fi
  # Refused until the stop of the work it had is seen: how long, and by whom.
  asked=$SECONDS
  if [ "${answer:0:1}" != 2 ]; then
    check "$n: refused with the page's words" "$(grep -cF "$wait_words" <<<"$answer")" 1
    check "those words are on the page" "$(grep -cF "$wait_words" "$doc")" 1
  fi
  for look in $(seq 1 24); do
    [ "${answer:0:1}" != 2 ] || break
    # A worker that came after the page's delete: the same line once more,
    # and then the other decisions the page names.
    if [ "$look" = 9 ]; then
      check "$n: start_fresh is taken by asking again" "refused for $((SECONDS - asked)) s" taken
      rows "$n"
      kubectl -n werft-workers logs -l "werft.session-id=${S[$n]}" --tail=6 2>&1 | cut -c1-400
      run_line "${lines[3]}"
    fi
    if [ "$look" = 17 ]; then
      echo "$n: refused after the second delete too, $((SECONDS - asked)) s"
      get "/v1/sessions/${S[$n]}" | jq -c '{status, admission_state, available_actions, start_fresh_available, attention}'
      turn="$(get "/v1/sessions/${S[$n]}/turns/$(last_turn "$n")" | jq -r .turn_id)"
      echo "$n abandon: $(decide "$n" abandon "$turn")"
    fi
    sleep 15
    answer="$(decide "$n" start_fresh)"
  done
  echo "$n start_fresh after $((SECONDS - asked)) s: $answer"
  rows "$n"
  check "$n: start_fresh is taken" "${answer:0:1}" 2
  if [ "${answer:0:1}" != 2 ]; then
    echo "$n close: $(decide "$n" close)"
    sleep 30
    rows "$n"
    get "/v1/sessions/${S[$n]}" | jq -c '{status, admission_state, available_actions}'
    continue
  fi
  next=$(($(last_turn "$n") + 1))
  say "${S[$n]}" "$(spec "$n-after" 0)"
  [ "$next" -lt 4 ] || wait_turn "${S[$n]}" $((next - 1))
  wait_turn "${S[$n]}" "$next"
  check "$n goes on" "$(get "/v1/sessions/${S[$n]}/turns/$next" | jq -r .status)" completed
done
state
restart_api
healthy
pass

echo "checks that did not hold: $bad"
[ "$bad" = 0 ]
