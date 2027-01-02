# Checks of this release's own steps. Sourced at the end of lib.sh.

served() { BUN_OPTIONS="--preload=$W/.github/upgrade-rehearsal/serve-manifest.ts" "$@"; }
next() { PROJECT="$PROJECT" bun "$W/.github/upgrade-rehearsal/next.ts" "$@"; }

GUIDE="${GUIDE:-$W/.github/upgrade-rehearsal/guide.mdx}"
AT_TABLES="#### 쓰지 않는 표와 열을 DB에서 지우는 릴리스"
AT_CONFIG="#### 설정 아홉을 없애고 둘을 하나로 합친 릴리스"
AT_ONCE="#### 같은 사실을 한 곳에만 적는 릴리스"
AT_PACKAGES="#### GitHub Packages 토큰을 비밀 값으로 옮긴 릴리스"
AT_OUTPUTS="#### 결과물 보존 기간을 고를 수 있는 릴리스"
AT_CALLED="#### GitHub에서 에이전트를 부를 수 있는 릴리스"

# <sql|bash> <n> <heading>: the section's nth block of that language, to the letter.
guide_block() {
  awk -v at="$3" -v lang="$1" -v want="$2" '
    $0 == at { on = 1; next }
    on && /^####? / { exit }
    on && $0 == "```" lang { n++; take = (n == want); next }
    /^```$/ { take = 0 }
    take' "$GUIDE"
}

# What an upgrade took: nothing from v0.10.0, and the guide's list from v0.8.0.
what_went() { # <label>
  local want="0 0"
  columns >"$R/columns-after"
  : >"$R/told-gone"
  if [ "$FROM" = v0.8.0 ]; then
    want="10 16"
    guide_block sql 3 "$AT_TABLES" | sed -n '/ARRAY\[/,/\]/p' | grep -oE "'[a-z_.]+'" | tr -d "'" | LC_ALL=C sort >"$R/told-gone"
  fi
  LC_ALL=C comm -23 "$R/columns-before" "$R/columns-after" >"$R/columns-gone"
  cut -d. -f1 "$R/columns-after" | LC_ALL=C sort -u >"$R/tables-after"
  awk -F. 'NR == FNR { left[$1]; next } { print ($1 in left) ? $0 : $1 }' "$R/tables-after" "$R/columns-gone" | LC_ALL=C sort -u >"$R/went"
  check "$1: what went [tables, columns]" "$(grep -vc '\.' "$R/went" || true) $(grep -c '\.' "$R/went" || true)" "$want"
  check "$1: what went and the guide's list differ in" "$(diff "$R/told-gone" "$R/went" | grep '^[<>]' | tr '\n' ' ' || true)" ""
  docker logs "$(cid migrate)" 2>&1 | grep -oE '[a-z_]+ is no longer a setting: [^"]*' | sort -u | sed 's/^/NOTE /' || true
}

# The guide's queries before an upgrade.
guide_queries() { # <label> <saved settings> <tokens>
  mkdir -p "$R/guide"
  guide_block sql 1 "$AT_CONFIG" >"$R/guide/config.sql"
  guide_block sql 1 "$AT_PACKAGES" >"$R/guide/packages.sql"
  check "$1: the guide has its queries" "$(grep -c installation_config "$R/guide/config.sql") $(grep -c secret_values "$R/guide/packages.sql")" "1 1"
  psql_ <"$R/guide/config.sql" >"$R/guide/config.out"
  sed 's/^/SEEN saved setting: /' "$R/guide/config.out"
  check "$1: saved settings that change" "$(wc -l <"$R/guide/config.out" | tr -d ' ')" "$2"
  check "$1: GitHub Packages tokens" "$(psql_ <"$R/guide/packages.sql")" "$3"
}
# <label> <agents>: shared-slack.sql, with the guide's own command.
guide_shared() {
  mkdir -p "$R/guide"
  guide_block sql 1 "$AT_ONCE" >"$R/guide/shared-slack.sql"
  guide_block bash 1 "$AT_ONCE" | sed "s/<postgres-container>/$(cid postgres)/" >"$R/guide/shared.sh"
  (cd "$R/guide" && bash shared.sh) >"$R/guide/shared.out"
  cut -c1-200 "$R/guide/shared.out"
  check "$1: agents that share a bot token" "$(grep -cE '^ .*\| +[0-9]+ *$' "$R/guide/shared.out" || true)" "$2"
}
guide_outputs() { # <label>: sessions with a deleted output
  mkdir -p "$R/guide"
  guide_block bash 1 "$AT_OUTPUTS" | sed "s/<postgres-container>/$(cid postgres)/" >"$R/guide/outputs.sh"
  bash "$R/guide/outputs.sh" >"$R/guide/outputs.out"
  check "$1: sessions the guide's command names" "$(wc -l <"$R/guide/outputs.out" | tr -d ' ')" "$2"
}

# "Before going back", to the letter, again until no session is at work.
before_back() { # <label> [<sessions at work the first time>]
  local i left first=""
  mkdir -p "$R/guide"
  guide_block bash 1 "$AT_CALLED" >"$R/guide/before-back.sh"
  check "$1: the guide has the command" "$(grep -c -- --before-older-release "$R/guide/before-back.sh")" 1
  for i in $(seq 40); do
    API_CONTAINER="$(cid api)" bash "$R/guide/before-back.sh" >"$R/before-back.log" 2>&1 || { tail -5 "$R/before-back.log" | cut -c1-300; break; }
    left="$(tr -d ' \n' <"$R/before-back.log" | grep -oE '"sessions_at_work":\[[^]]*\]' | tail -1)"
    [ -n "$first" ] || { first="$(grep -oE '[0-9a-f-]{36}' <<<"$left" | wc -l | tr -d ' ')"; sed -E 's/[0-9a-f]{8}-[0-9a-f-]{27}/{id}/g; s/^/SEEN /' "$R/before-back.log" | tail -12 | cut -c1-400; }
    [ "$left" != '"sessions_at_work":[]' ] || break
    sleep 15
  done
  check "$1: sessions at work, the first time" "${first:-none}" "${2:-0}"
  check "$1: sessions at work in the end (after $i times)" "$left" '"sessions_at_work":[]'
}

# Names an env file may still have. Nothing reads them.
old_names() {
  printf '%s\n' AUTH_MODE=none GITHUB_PACKAGES_API_URL=https://packages.example.com GITHUB_PACKAGES_NPM_URL=https://packages.example.com \
    EXECUTION_WORKSPACE_GC_MIN_AGE_SEC=7200 SESSION_ARCHIVE_AFTER_DAYS=99 SESSION_ARCHIVE_DRY_RUN=false CHECKPOINT_GC_DRY_RUN=true \
    PENDING_REQUEST_TTL_SEC=60 SLACK_ROLE_CLOSE_LINKS=1 WORKSPACE_ENFORCE=off SESSION_TOKEN_LIMIT=1 >>"$TEST_OPS_ENV_FILE"
}

# ---- two agents with one bot token ----
refused_shared() {
  local rc=0
  snapshot "shared-before"
  journal >"$R/journal-before"
  try_upgrade || rc=$?
  grep -vE '^ Container ' "$R/upgrade.log" | tail -25 | cut -c1-500
  docker logs "$(cid migrate)" >"$R/migrate.log" 2>&1 || true
  check "shared token: upgrade stops: exit code" "$rc" 1
  check "shared token: migrate says so" "$(cat "$R/migrate.log" "$R/upgrade.log" | grep -q 'Refusing to migrate, nothing was changed' && echo yes || echo no)" yes
  check "shared token: it names both agents" "$(cat "$R/migrate.log" "$R/upgrade.log" | grep -oE 'twin[ab]' | sort -u | tr '\n' ' ')" "twina twinb "
  snapshot "shared-after"
  journal >"$R/journal-after"
  journal_moved "shared token" "$R/journal-before" "$R/journal-after" 0 0
  data compare "shared token" "$R/snap/shared-before" "$R/snap/shared-after" same
  running_release "shared token: where it stopped"
}
# "Start v0.10.0 again, unlink and upgrade again."
old_again() {
  local rc=0
  (cd "$W/src-$FROM" && scripts/test-ops.sh start) >"$R/start.log" 2>&1 || rc=$?
  grep -vE '^ Container ' "$R/start.log" | tail -6 | cut -c1-500
  echo "SEEN shared token: start in the release before's checkout: exit code $rc"
  if [ "$rc" != 0 ]; then
    rc=0
    (cd "$W/src-$FROM" && scripts/test-ops.sh upgrade "$R/release-$FROM.json") >"$R/start.log" 2>&1 || rc=$?
    grep -vE '^ Container ' "$R/start.log" | tail -6 | cut -c1-500
    echo "SEEN shared token: upgrade to the release before: exit code $rc"
  fi
  check "shared token: the release before is started again as the guide says" "$rc" 0
  running_release "shared token: after the guide's step"
  [ "$rc" != 0 ] || return 0
  # Not in the guide for this release: the rest of the scene still wants a look.
  cp "$R/release-$FROM.json" "$TEST_OPS_STATE_DIR/pending.json"
  rc=0
  (cd "$W/src-$FROM" && scripts/test-ops.sh upgrade "$R/release-$FROM.json") >"$R/start.log" 2>&1 || rc=$?
  grep -vE '^ Container ' "$R/start.log" | tail -6 | cut -c1-500
  echo "SEEN shared token: with pending.json replaced by hand: exit code $rc"
  running_release "shared token: after that"
}

# ---- the database's network ----
db_place() { # <label> <networks wanted> <egress proxy with it: yes|no>
  local nets with=no n
  nets="$(docker inspect "$(cid postgres)" --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' | sed "s/${PROJECT}_//g; s/ *$//")"
  check "$1: postgres is on" "$nets" "$2"
  for n in $nets; do
    docker inspect "$(cid egress-proxy)" --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' | grep -qw "${PROJECT}_$n" && with=yes
  done
  check "$1: the egress proxy is on a network of postgres" "$with" "$3"
  docker inspect "$(cid postgres)" --format '{{json .HostConfig.PortBindings}} {{range .Mounts}}{{.Name}} {{.Destination}} {{end}}' >"$R/db-place-now"
  echo "SEEN $1: $(cat "$R/db-place-now")"
  [ -s "$R/db-place" ] || cp "$R/db-place-now" "$R/db-place"
  check "$1: postgres's port and volume are as before" "$(cmp -s "$R/db-place" "$R/db-place-now" && echo yes || echo no)" yes
}
reader_on() {
  docker run -d --name rehearsal-reader --network "${PROJECT}_default" --entrypoint sleep \
    "$(docker inspect "$(cid postgres)" --format '{{.Config.Image}}')" infinity >/dev/null
}
reader() { # <label> <wanted>
  check "$1: a container of one's own on default finds postgres" "$(docker exec rehearsal-reader pg_isready -q -t 5 -U postgres -d sessions -h postgres 2>/dev/null && echo yes || echo no)" "$2"
}
probe_on() {
  nohup setsid bash "$W/.github/upgrade-rehearsal/probe.sh" "$PROJECT" "$R/probe" >/dev/null 2>&1 &
  echo $! >"$R/probe.pid"
}
probe_off() { # <label>
  kill -- "-$(cat "$R/probe.pid")" 2>/dev/null || kill "$(cat "$R/probe.pid")" 2>/dev/null || true
  for n in 2 3; do
    awk -v n="$n" -v at="$1" '
      function close_() { if (from) { total += last - from; if (last - from > most) most = last - from; times++; from = 0 } }
      $n == "down" { if (!from) from = $1; last = $1; next }
      { if (from) last = $1; close_() }
      END { close_(); printf "SEEN %s: %s was down %d time(s), %.1f s in all, %.1f s at most\n", at, n == 2 ? "the server" : "the database", times, total, most }' "$R/probe"
  done
  : >"$R/probe"
}

# ---- deleted outputs ----
delete_outputs() {
  local rc=0
  echo "SEEN outputs with an end: $(psql_ -c 'SELECT count(*) FROM checkpoint_output_expiries')"
  psql_ -c "UPDATE checkpoint_output_expiries SET expires_at = now() - interval '1 hour'"
  docker exec "$(cid maintenance)" bun run apps/control-host/src/cli/checkpoint-gc.ts >"$R/gc.log" 2>&1 || rc=$?
  tail -4 "$R/gc.log" | cut -c1-500
  check "outputs: the collector's exit code" "$rc" 0
  check "outputs: some are deleted" "$(psql_ -c 'SELECT count(*) > 0 FROM checkpoint_output_expiries WHERE deleted_at IS NOT NULL')" t
}
pointers() { psql_ -c "SELECT md5(string_agg(id::text || ' ' || coalesce(checkpoint_revision::text, '-'), ',' ORDER BY id)) FROM sessions"; }

# Idle in its transaction, so only who wants the table waits for it. The upgrade
# makes postgres anew, which lets go of a lock: taken again at once.
hold_lock() {
  touch "$R/hold"
  (
    set +e
    while [ -e "$R/hold" ]; do
      (echo "BEGIN; LOCK TABLE turns IN ROW EXCLUSIVE MODE;"; while [ -e "$R/hold" ] && sleep 1; do echo; done) | psql_
      sleep 0.2
    done
  ) >/dev/null 2>&1 &
}
