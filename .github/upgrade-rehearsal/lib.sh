# Checks and probes for the upgrade rehearsal. Sourced by the workflow steps.
# Nothing here prints a row's content or a credential.

# Only the step's own shell reads this file: the product's scripts must not.
unset BASH_ENV
W="$GITHUB_WORKSPACE"
R="$RUNNER_TEMP/rehearsal"
PROJECT="${PROJECT:-werft-test-ops}"

check() { # <name> <seen> <wanted>
  echo "CHECK $1: $2 (want $3)"
  [ "$2" = "$3" ] || echo "$1: $2 (want $3)" >>"$R/failed"
}

cid() { docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=$1" | head -1; }

psql_() {
  # shellcheck disable=SC2016
  docker exec -i "$(cid postgres)" sh -c 'psql -v ON_ERROR_STOP=1 -X -q -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' sh "$@"
}

# One file per table, one jsonb row a line. Stays on the runner.
snapshot() { # <label>
  local dir="$R/snap/$1" t
  mkdir -p "$dir"
  for t in $(psql_ -c "select schemaname||'.'||tablename from pg_tables where schemaname in ('public','drizzle') order by 1"); do
    psql_ -c "select to_jsonb(t) from \"${t%%.*}\".\"${t#*.}\" t" >"$dir/$t"
  done
  echo "snapshot $1: $(find "$dir" -type f | wc -l | tr -d ' ') tables, $(cat "$dir"/* | wc -l | tr -d ' ') rows"
}

journal() { psql_ -c "select hash||' '||created_at from drizzle.__drizzle_migrations order by created_at"; }

# What the release before does not have.
new_migrations() {
  comm -13 <(ls "$W/src-$FROM/packages/db/migrations" | sort) <(ls "$W/target/packages/db/migrations" | sort) | grep -c '\.sql$'
}

# The digests of the image a container was made from. `docker ps` leaves them out.
digest_of() { # <container>
  docker image inspect "$(docker inspect "$1" --format '{{.Image}}')" --format '{{range .RepoDigests}}{{.}} {{end}}'
}

# The images that run are the ones the candidate's summary names.
candidate() { # <label>
  local file="$W/.github/upgrade-rehearsal/candidate.json" id name odd="" n=0
  jq -r '.control_host, .worker, .egress_proxy' "$file" >"$R/candidate"
  while read -r id name; do
    case "$name" in postgres | localstack | local-s3-init) continue ;; esac
    n=$((n + 1))
    digest_of "$id" | grep -qF -f "$R/candidate" || odd="$odd $name"
  done < <(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.ID}} {{.Label "com.docker.compose.service"}}')
  check "$1: containers not of the candidate's digests (of $n)" "${odd:-none}" none
  check "$1: api's digest" "$(digest_of "$(cid api)" | grep -oE 'sha256:[0-9a-f]{64}' | head -1)" "$(jq -r .control_host "$file")"
  check "$1: egress proxy's digest" "$(digest_of "$(cid egress-proxy)" | grep -oE 'sha256:[0-9a-f]{64}' | head -1)" "$(jq -r .egress_proxy "$file")"
}

# <label> <before> <after>: rows of the journal gone, and rows added.
journal_moved() {
  check "$1: journal rows gone" "$(comm -23 <(sort "$2") <(sort "$3") | wc -l | tr -d ' ')" "$4"
  check "$1: journal rows added" "$(comm -13 <(sort "$2") <(sort "$3") | wc -l | tr -d ' ')" "$5"
}

short() { sha256sum "$1" | cut -c1-16; }

containers() {
  docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.ID}}' |
    xargs docker inspect --format '{{.Name}} {{.Id}} {{.State.StartedAt}} {{.State.Status}}' | sort
}

running_names() {
  docker ps --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Names}}' | sort | tr '\n' ' '
}

migrate_stamp() {
  docker inspect "$(cid migrate)" --format '{{.Id}} {{.State.StartedAt}} {{.State.ExitCode}}' | cut -c1-12,65-
}

runtime_count() {
  docker ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter label=com.docker.compose.service=conversation-runtime | wc -l | tr -d ' '
}

container_logs() {
  local c
  for c in $(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Names}}'); do
    docker logs "$c" 2>&1
  done
}

readyz_code() { curl -sS -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:3000/readyz || true; }

healthy() { # <label>
  local bad
  sleep 30
  docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Names}} | {{.Status}} | {{.Image}}'
  bad="$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.ID}}' |
    xargs docker inspect --format '{{.Name}} {{.State.Status}} {{.State.ExitCode}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' |
    awk '!(($2=="running" && ($4=="healthy" || $4=="none")) || ($2=="exited" && $3==0)) {print $1}' | tr '\n' ' ')"
  check "$1: containers not healthy" "${bad:-none}" none
  check "$1: readyz" "$(readyz_code)" 200
}

# Error lines since <since>, counted by message; a missing column or a broken
# condition must not appear at all.
errors() { # <label> <since>
  local top c m
  : >"$R/since-logs"
  : >"$R/errors"
  for c in $(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Names}}'); do
    docker logs --since "$2" "$c" >"$R/one-log" 2>&1
    cat "$R/one-log" >>"$R/since-logs"
    { grep -E '"level":"(error|fatal)"|"level":(50|60)|(ERROR|FATAL|PANIC):' "$R/one-log" || true; } |
      while IFS= read -r line; do
        m="$(jq -r '.msg // .message // empty' 2>/dev/null <<<"$line" || true)"
        [ -n "$m" ] || m="$(sed -E 's/^.*(ERROR|FATAL|PANIC):/\1:/' <<<"$line")"
        printf '%s | %.200s\n' "$c" "$m"
      done >>"$R/errors"
  done
  sort "$R/errors" | uniq -c | sort -rn | head -20
  top="$(sort "$R/errors" | uniq -c | sort -rn | awk 'NR==1{print $1}')"
  check "$1: 'column does not exist' lines" "$(grep -cE 'column [^ ]+( of relation [^ ]+)? does not exist' "$R/since-logs" || true)" 0
  check "$1: lines with 'does not exist'" "$(grep 'does not exist' "$R/since-logs" | grep -vcE 'NOTICE|skipping' || true)" 0
  check "$1: 'deadlock detected' lines" "$(grep -c 'deadlock detected' "$R/since-logs" || true)" 0
  check "$1: 'violates check constraint' lines" "$(grep -c 'violates check constraint' "$R/since-logs" || true)" 0
  check "$1: PostgreSQL ERROR lines" "$(docker logs --since "$2" "$(cid postgres)" 2>&1 | grep -c 'ERROR:' || true)" 0
  check "$1: most repeats of one error line is at most 3" "$([ "${top:-0}" -le 3 ] && echo yes || echo "no, $top")" yes
}

# The first-owner scene of that release's checkout, which also keeps the
# account for later logins. A copy, so the checkout stays clean.
first_owner() { # <checkout>
  (
    cd "$1"
    sed -e 's/^import { mkdtempSync, readFileSync, rmSync } from "node:fs";/import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";/' \
      -e 's/^  console.log("logged in: the first screen is open");/  writeFileSync(process.env.ACCOUNT_FILE!, JSON.stringify({ email, password }), { mode: 0o600 });\n&/' \
      tests/test-ops-runtime/first-owner.scene.ts >tests/test-ops-runtime/rehearsal-owner.scene.ts
    # The page dropped this field before the scene did.
    grep -q workspace_slug apps/web/src/routes/bootstrap.tsx || sed -i '/workspace_slug:/d' tests/test-ops-runtime/rehearsal-owner.scene.ts
    ACCOUNT_FILE="$R/account.json" E2E_API_URL=http://127.0.0.1:3000 bun test ./tests/test-ops-runtime/rehearsal-owner.scene.ts
    rm tests/test-ops-runtime/rehearsal-owner.scene.ts
  )
  test -s "$R/account.json"
}

release_file() { # <release-manifest.json> <out>
  "$TEST_OPS_SCRIPT" manifest "$1" "$R/settings.json" >"$2"
}

# What init-config made up, masked before anything else runs.
keep_secrets() {
  local one
  sed -nE 's/^(POSTGRES_PASSWORD|POSTGRES_APP_PASSWORD|EGRESS_AUTHORIZER_TOKEN|PLATFORM_SECRET_KEY)=(.+)$/\2/p' "$TEST_OPS_ENV_FILE" >"$R/passwords"
  while read -r one; do echo "::add-mask::$one"; done <"$R/passwords"
  sed -nE 's/^POSTGRES_PASSWORD=(.+)$/\1/p' "$TEST_OPS_ENV_FILE" >"$R/new-password"
  check "generated secrets are kept to look for" "$([ -s "$R/new-password" ] && echo yes || echo no)" yes
}

restarts() { # <label>
  check "$1: container restarts" "$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" | xargs docker inspect --format '{{.RestartCount}}' | awk '{n+=$1} END {print n+0}')" 0
}

# Counts only, over every container's log and every kept output.
no_password() { # <label>
  container_logs >>"$R/all-output.log"
  cat "$R"/*.log >"$R/searched" 2>/dev/null || true
  check "$1: lines with a generated secret" "$(grep -cF -f "$R/passwords" "$R/searched" || true)" 0
}

# What the release in <checkout> says of every saved session for <image>,
# counted by reason, with ids and digests left out.
judged() { # <label> <checkout> <image>
  local rc=0
  (cd "$W/$2" && scripts/verify-restore.sh --project "$PROJECT" --bucket claude-sessions --object-store localstack --image "$3") >"$R/judged.log" 2>&1 || rc=$?
  echo "SEEN $1: exit code $rc, plans that pass $(grep -cE '^PASS .* plan: ' "$R/judged.log" || true), that fail $(grep -cE '^FAIL .* plan: ' "$R/judged.log" || true)"
  { grep '^FAIL ' "$R/judged.log" || true; } |
    sed -E 's/[0-9a-f]{8}-[0-9a-f-]{27}(@[0-9]+)?/{id}/g; s/[0-9a-f]{12,}/{hex}/g' | cut -c1-300 | sort | uniq -c | sort -rn | head -8
}

# What the check says of each saved session, by the talks' names.
why_refused() { # <label> <log>
  local image from args
  grep -hE '^upgrade (impact|previous):' "$2" | sort | uniq -c | sed "s|^|SEEN $1: |" | cut -c1-300
  for image in $(grep -oE 'plans asked for image [^ ]+' "$2" | awk '{print $NF}' | sort -u); do
    from="src-$FROM"
    args=()
    if [ "$image" = "$(jq -r .images.worker "$R/release-new.json")" ]; then
      from=target
      jq -c '.workerRuntime.restorableRuntimes' "$W/.github/upgrade-rehearsal/release-manifest.json" >"$R/restorable.json"
      args=(--restorable-runtimes "$R/restorable.json")
    fi
    (cd "$W/$from" && scripts/verify-restore.sh --project "$PROJECT" --bucket claude-sessions --object-store localstack --image "$image" ${args[@]+"${args[@]}"}) >"$R/judged.log" 2>&1 || true
    echo "SEEN $1: asked $from for ${image##*:}: $(grep -cE '^PASS .* plan: ' "$R/judged.log" || true) plans pass, $(grep -c '^FAIL ' "$R/judged.log" || true) lines fail"
    jq -r '.talks | to_entries[] | "\(.value.id) \(.key)"' "$R/talks.json" >"$R/names"
    { grep '^FAIL ' "$R/judged.log" || true; } | while read -r line; do
      while read -r id name; do line="${line//$id/<$name>}"; done <"$R/names"
      echo "SEEN $1: $line"
    done | sed -E 's/[0-9a-f]{12,}/{hex}/g' | cut -c1-420 | head -40
  done
}

# The guide's step for an exit 3 that names sessions: review the list, then
# the same command with a file of exactly those ids. Sets APPROVE.
approval_of() { # <label> <log>
  local list
  APPROVE=""
  list="$(sed -nE 's/.*affected sessions are in (.*\.sessions); after review.*/\1/p' "$2" | tail -1)"
  [ -s "$list" ] || return 1
  APPROVE="$R/approved.txt"
  cp "$list" "$APPROVE"
  why_refused "$1" "$2" || echo "SEEN $1: why it was refused could not be read"
  echo "SEEN $1: refused with exit 3, $(grep -c . "$list") of $(psql_ -c 'SELECT count(DISTINCT session_id) FROM checkpoints WHERE collected_at IS NULL') saved sessions named; run again with the list approved"
}

# Who has which address: an upgrade makes containers again.
where_at() { # <label>
  local n
  for n in $(docker network ls --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Name}}'); do
    docker network inspect "$n" --format '{{range .Containers}}{{.Name}}={{.IPv4Address}} {{end}}' | sed "s|^|SEEN $1: addresses on $n: |"
  done
}
# What an address is held for: the names that answered with it of late.
held_at() { # <label>
  local at
  at="$(docker inspect "$(cid localstack)" --format "{{(index .NetworkSettings.Networks \"${PROJECT}_default\").IPAddress}}")"
  psql_ -F ' ' -c "SELECT host, address, date_trunc('second', now() - answered_at) FROM installation_host_addresses WHERE answered_at > now() - interval '10 minutes' ORDER BY answered_at DESC" | sed "s|^|SEEN $1: answered of late: |"
  psql_ -F ' ' -c "SELECT component, addresses, date_trunc('second', now() - reported_at), stopped_at IS NOT NULL FROM installation_component_addresses WHERE reported_at > now() - interval '10 minutes' ORDER BY reported_at DESC" | sed "s|^|SEEN $1: reported of late: |"
  echo "SEEN $1: LocalStack is at $at, which others held in the last 5 minutes: $(psql_ -c "SELECT string_agg(DISTINCT who, ',') FROM (SELECT host AS who FROM installation_host_addresses WHERE address = '$at' AND host <> 'localstack' AND answered_at > now() - interval '330 seconds' UNION SELECT component FROM installation_component_addresses WHERE '$at' = ANY (addresses::text[]) AND component <> 'inspected' AND reported_at > now() - interval '330 seconds') held")"
}
upgrade_once() { # <label> [arguments]
  local label="$1" rc=0
  shift
  where_at "$label, before"
  (cd "$W/target" && served scripts/test-ops.sh upgrade "$R/release-new.json" "$@") >"$R/upgrade.log" 2>&1 || rc=$?
  cat "$R/upgrade.log" >>"$R/upgrades.log"
  if [ "$rc" = 3 ] && approval_of "$label" "$R/upgrade.log"; then
    rc=0
    (cd "$W/target" && served scripts/test-ops.sh upgrade "$R/release-new.json" "$@" --approve-sessions "$APPROVE") >"$R/upgrade.log" 2>&1 || rc=$?
    cat "$R/upgrade.log" >>"$R/upgrades.log"
  fi
  grep -vE '^ Container ' "$R/upgrade.log" | tail -30
  check "$label: upgrade exit code" "$rc" 0
  where_at "$label, after"
  held_at "$label, after" || echo "SEEN held addresses could not be read"
  [ "$rc" = 0 ] || return 1
  candidate "$label"
}

# The head's backup of a running installation, and what must be as before.
head_backup() { # <label> <wanted exit>
  local rc=0 before_running before_migrate before_runtime dir
  before_running="$(running_names)"
  before_migrate="$(migrate_stamp)"
  before_runtime="$(runtime_count)"
  ls "$TEST_OPS_STATE_DIR/backups" 2>/dev/null | sort >"$R/backups-was" || true
  (cd "$W/target" && served scripts/test-ops.sh backup) >"$R/backup.log" 2>&1 || rc=$?
  grep -vE '^ Container ' "$R/backup.log" | tail -25
  check "$1: backup exit code" "$rc" "$2"
  dir="$(ls "$TEST_OPS_STATE_DIR/backups" | sort | comm -13 "$R/backups-was" - | head -1)"
  echo "$1: backup folder ${dir:-none}"
  if [ "$2" = 0 ]; then
    BACKUP_DIR="$TEST_OPS_STATE_DIR/backups/$dir"
    check "$1: backup folder complete (name)" "$(case "$dir" in *.partial | *.failed | '') echo no ;; *) echo yes ;; esac)" yes
    check "$1: manifest.json present" "$([ -s "$BACKUP_DIR/manifest.json" ] && echo yes || echo no)" yes
    check "$1: checksums verify" "$( (cd "$BACKUP_DIR" && sha256sum --quiet -c SHA256SUMS >/dev/null 2>&1) && echo yes || echo no)" yes
  fi
  healthy "$1"
  check "$1: running containers" "$(running_names)" "$before_running"
  check "$1: conversation runtimes" "$(runtime_count)" "$before_runtime"
  check "$1: migrate container (id, started, exit) untouched" "$(migrate_stamp)" "$before_migrate"
}

# A well-formed checkpoint object, sealed for no image this run has, written
# with the product's own store. Sets REF, SHA, VERSION.
UNRESTORABLE=00000000-0000-4000-8000-00000000c0de
prepare_checkpoint() {
  cp "$W/.github/upgrade-rehearsal/seed-checkpoint.ts" "$W/target/scripts/lib/rehearsal-seed.ts"
  read -r REF SHA VERSION < <(cd "$W/target" && bash -c '. scripts/lib/backup-lib.sh; with_object_store werft-test-ops claude-sessions bun run scripts/lib/rehearsal-seed.ts "$1"' _ "$UNRESTORABLE")
  rm "$W/target/scripts/lib/rehearsal-seed.ts"
  [ -n "$VERSION" ]
}

insert_checkpoint() {
  psql_ -c "INSERT INTO sessions (id, owner_id, workspace_id, status, admission_state, repository_mode, checkpoint_revision)
    SELECT '$UNRESTORABLE', u.id::text, w.id, 'stopped', 'closed', 'none', 1 FROM users u, workspaces w LIMIT 1"
  psql_ -c "INSERT INTO checkpoints (session_id, revision, manifest_ref, manifest_sha256, manifest_version)
    VALUES ('$UNRESTORABLE', 1, '$REF', '$SHA', '$VERSION')"
}

uncollected() { psql_ -c 'SELECT count(*) FROM checkpoints WHERE collected_at IS NULL'; }

data() { bun "$W/.github/upgrade-rehearsal/data.ts" "$@"; }
talks() { PROJECT="$PROJECT" bun "$W/.github/upgrade-rehearsal/talks.ts" "$@"; }

# The model of the sessions, on the installation's own network.
fake_model() { # [container name]
  docker run -d --name "${1:-rehearsal-fake-messages}" --network "${PROJECT}_default" --network-alias fake-messages \
    -v "${MODEL_SRC:-$W/src-$FROM}:/app" -w /app "$BUN_IMAGE" bun run packages/testkit/src/fakes/anthropic-main.ts >/dev/null
  sleep 5
}

workers() { docker ps -q --filter name=ap-worker- | wc -l | tr -d ' '; }

# An idle session's worker leaves by itself; rows stop changing after that.
quiet() {
  local i
  for i in $(seq 90); do
    [ "$(workers)" != 0 ] || break
    sleep 10
  done
  echo "workers running after $((i * 10 - 10)) s: $(workers)"
  sleep 15
}

# "<table> <rows>" a line.
counts() {
  local t
  for t in $(psql_ -c "select schemaname||'.'||tablename from pg_tables where schemaname in ('public','drizzle') order by 1"); do
    echo "$t $(psql_ -c "select count(*) from \"${t%%.*}\".\"${t#*.}\"")"
  done
}

# The guide's first step back where LocalStack keeps the files, from the
# checkout of the release that runs. With moved model calls it refuses.
stop_for_back() { # <label>
  local rc=0 was
  was="$(stamps)"
  (cd "$W/target" && served scripts/test-ops.sh backup --stop --before-rollback) >"$R/stop-back.log" 2>&1 || rc=$?
  grep -vE '^ Container |"level":"(info|warn)"' "$R/stop-back.log" | cut -c1-500 | tail -12
  if [ "$(psql_ -c 'SELECT count(*) FROM model_call_archives')" != 0 ]; then
    check "$1: the backup before it refuses moved calls" "$(grep -c 'nothing was stopped' "$R/stop-back.log")" 1
    check "$1: and stops nothing" "$([ "$(stamps)" = "$was" ] && echo same || echo changed)" same
    return 0
  fi
  check "$1: the backup before it: exit code" "$rc" 0
  check "$1: what runs then" "$(running_names)" "$PROJECT-localstack-1 $PROJECT-postgres-1 "
}

# Back to the release before, as the guide says: that backup, then the older
# release's own `upgrade` with its release file, from its checkout. No SQL.
# With BACK_DIR the one checkout on the host moves, so LocalStack stays.
rolled_back() { # <label>
  local rc=0
  where_at "$1, before"
  snapshot "$1-before"
  journal >"$R/journal-before"
  measure "$1: before"
  date -u +%Y-%m-%dT%H:%M:%SZ >"$R/since"
  stop_for_back "$1"
  if [ "${BACK_DIR:-}" = "$W/target" ]; then
    git -C "$W/target" fetch -q --depth=1 "file://$W/src-$FROM" "refs/tags/$FROM:refs/tags/$FROM"
    checkout_at "$FROM"
  fi
  (cd "${BACK_DIR:-$W/src-$FROM}" && scripts/test-ops.sh upgrade "$R/release-$FROM.json") >"$R/rollback.log" 2>&1 || rc=$?
  if [ "$rc" = 3 ] && approval_of "$1" "$R/rollback.log"; then
    rc=0
    (cd "${BACK_DIR:-$W/src-$FROM}" && scripts/test-ops.sh upgrade "$R/release-$FROM.json" --approve-sessions "$APPROVE") >"$R/rollback.log" 2>&1 || rc=$?
  fi
  grep -vE '^ Container ' "$R/rollback.log" | tail -30
  check "$1: exit code" "$rc" 0
  where_at "$1, after"
  held_at "$1, after" || echo "SEEN held addresses could not be read"
  [ "$rc" = 0 ] || return 1
  check "$1: api runs the released image" "$(docker inspect "$(cid api)" --format '{{.Config.Image}}')" "$(jq -r .images.control_host "$R/release-$FROM.json")"
  snapshot "$1-after"
  journal >"$R/journal-after"
  measure "$1: after"
  journal_moved "$1" "$R/journal-before" "$R/journal-after" 0 0
  data compare "$1" "$R/snap/$1-before" "$R/snap/$1-after" same
  healthy "$1"
}

# A backup with the writers left stopped, and the row counts it was taken at.
stopped_backup() { # <label> <name>
  local rc=0
  ls "$TEST_OPS_STATE_DIR/backups" 2>/dev/null | sort >"$R/backups-was" || true
  (cd "$W/target" && served scripts/test-ops.sh backup --stop) >"$R/backup-$2.log" 2>&1 || rc=$?
  grep -vE '^ Container ' "$R/backup-$2.log" | tail -15
  check "$1: exit code" "$rc" 0
  BACKUP_DIR="$TEST_OPS_STATE_DIR/backups/$(ls "$TEST_OPS_STATE_DIR/backups" | sort | comm -13 "$R/backups-was" - | head -1)"
  check "$1: manifest.json present" "$([ -s "$BACKUP_DIR/manifest.json" ] && echo yes || echo no)" yes
  echo "$BACKUP_DIR" >"$R/dir-$2"
  counts >"$R/counts-$2"
  printf '{"checkpoints":%s}\n' "$(uncollected)" >"$R/marks-$2.json"
  cp "$R/talks.json" "$R/talks-$2.json"
  cp "$R/expect.json" "$R/expect-$2.json"
  echo "$1: $(awk '{n+=$2} END {print NR " tables, " n " rows"}' "$R/counts-$2"), checkpoints $(uncollected)"
}

# What the installation runs besides its database and object store, and its
# workers' networks and volumes.
remove_apps() {
  local ids
  ids="$(docker ps -aq --filter label=werft.installation=test-ops)"
  # shellcheck disable=SC2086
  [ -z "$ids" ] || docker rm -f $ids >/dev/null 2>&1 || true
  for s in api scheduler reconciler slack maintenance egress-proxy conversation-runtime migrate; do
    ids="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=$s")"
    # shellcheck disable=SC2086
    [ -z "$ids" ] || docker rm -f $ids >/dev/null
  done
  docker volume ls -q --filter label=werft.installation=test-ops | xargs -r docker volume rm -f >/dev/null
  docker network ls -q --filter label=werft.installation=test-ops | xargs -r docker network rm >/dev/null 2>&1 || true
  echo "left of $PROJECT: $(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Names}}' | sort | tr '\n' ' ')"
}

# Restores into a project that is not there yet, starts that release's apps on
# it and uses it.
restore_into() { # <label> <backup name> <checkout> <release file> <project> <port base>
  local label="$1" dir="$W/$3" file="$4" into="$5" rc=0 held store tables from since
  image() { jq -r ".images.$1" "$file"; }
  docker tag "$(image control_host)" "$into-migrate"
  read -r from <"$R/dir-$2"
  (cd "$dir" && read -r POSTGRES_PASSWORD <"$R/new-password" && export POSTGRES_PASSWORD && scripts/restore.sh "$from" --into "$into" --port-base "$6") >"$R/restore-$2.log" 2>&1 || rc=$?
  grep -vE '^ (Container|Network|Volume) ' "$R/restore-$2.log" | grep -v postgresql: | tail -25
  check "$label: restore.sh exit code" "$rc" 0
  [ "$rc" = 0 ] || return 1
  rc=0
  (cd "$dir" && scripts/verify-restore.sh --project "$into") >"$R/verify-$2.log" 2>&1 || rc=$?
  tail -5 "$R/verify-$2.log"
  check "$label: verify-restore.sh exit code" "$rc" 0
  PROJECT="$into"
  counts >"$R/counts-$2-restored"
  # A trigger forgets the remembered bundle checks when the pins move, and a
  # restore the addresses of the original's containers.
  tables="$(diff "$R/counts-$2" "$R/counts-$2-restored" | grep '^[<>]' | grep -vE 'checkpoint_bundle_verdicts|installation_(component|host)_addresses' | tr '\n' ' ' || true)"
  check "$label: tables whose row count differs" "${tables:-none}" none
  if [ -n "${MEASURE:-}" ]; then
    measure restored >"$R/measure-restored"
    check "$label: tables whose sums differ" "$(diff <(cut -d'|' -f2- "$R/measure-$MEASURE") <(cut -d'|' -f2- "$R/measure-restored") | grep '^[<>]' | tr '\n' ' ')" ""
  fi
  check "$label: checkpoints" "$(uncollected)" "$(jq -r '.checkpoints // empty' "$R/marks-$2.json")"
  # The API refuses a connection to an address the original's containers
  # reported in the last five minutes; the model may have got one of them.
  for _ in $(seq 40); do
    held="$(psql_ -c "select count(*) from installation_component_addresses where reported_at > now() - interval '5 minutes'")"
    [ "$held" != 0 ] || break
    sleep 10
  done
  fake_model "fake-$into"
  store="$(cid localstack)"
  date -u +%Y-%m-%dT%H:%M:%SZ >"$R/since"
  rc=0
  env -i PATH="$PATH" HOME="$HOME" API_IMAGE="$(image control_host)" WORKER_IMAGE="$(image worker)" \
    EGRESS_PROXY_IMAGE="$(image egress_proxy)" \
    docker compose --project-name "$into" --env-file "$TEST_OPS_ENV_FILE" --profile apps \
    -f "$dir/infra/compose.core.yml" -f "$dir/infra/compose.test-ops.yml" \
    -f "$dir/infra/compose.test-ops.localstack.yml" up -d --no-recreate --wait --wait-timeout 300 \
    api scheduler reconciler slack maintenance >"$R/up-$2.log" 2>&1 || rc=$?
  tail -5 "$R/up-$2.log"
  check "$label: apps start" "$rc" 0
  check "$label: object store kept its container" "$(cid localstack)" "$store"
  healthy "$label"
  cp "$R/talks-$2.json" "$R/talks.json"
  cp "$R/expect-$2.json" "$R/expect.json"
  data verify "$label"
  FAKE="fake-$into" talks turns "$label"
  FAKE="fake-$into" talks recall "$label" alpha
  talks routine "$label" on
  read -r since <"$R/since"
  errors "$label" "$since"
}

old_backup() { # <label> [--stop]: with the release before. Sets BACKUP_DIR.
  local rc=0
  ls "$TEST_OPS_STATE_DIR/backups" 2>/dev/null | sort >"$R/backups-was" || true
  # shellcheck disable=SC2086
  (cd "$W/src-$FROM" && scripts/test-ops.sh backup ${2:-}) >"$R/old-backup.log" 2>&1 || rc=$?
  grep -vE '^ Container |"level":"(info|warn)"' "$R/old-backup.log" | cut -c1-600 | tail -15
  check "$1: exit code" "$rc" 0
  BACKUP_DIR="$TEST_OPS_STATE_DIR/backups/$(ls "$TEST_OPS_STATE_DIR/backups" | sort | comm -13 "$R/backups-was" - | head -1)"
}

people() { PROJECT="$PROJECT" bun "$W/.github/upgrade-rehearsal/people.ts" "$@"; }
hidden() { PROJECT="$PROJECT" bun "$W/.github/upgrade-rehearsal/hidden.ts" "$@"; }
moved() { PROJECT="$PROJECT" bun "$W/.github/upgrade-rehearsal/moved.ts" "$@"; }

# Rows, and the sum of every cost and token column, of the tables that hold
# audit, money, sessions and saves.
measure() { # <phase>
  local t c sums
  for t in $(psql_ -c "select tablename from pg_tables where schemaname = 'public' and (tablename ~ '(usage|budget|exchange|adjust|spend|cost)' or tablename in ('receipts','authz_decisions','conversation_calls','model_calls','model_call_archives','session_event_archives','sessions','turns','events','checkpoints','session_shares','session_share_targets')) order by 1"); do
    sums="$(psql_ -c "select coalesce(string_agg(format('sum(%I)', column_name), ',' order by column_name), '') from information_schema.columns where table_schema = 'public' and table_name = '$t' and column_name ~ '(cost_usd|converted_usd|tokens)$' and data_type in ('numeric','bigint','integer')")"
    c="$(psql_ -c "select count(*)${sums:+, $sums} from \"$t\"")"
    [ "${c%%|*}" = 0 ] || echo "MEASURE $1 | $t | $c"
  done
}

# Triggers, functions, constraints, indexes and grants on tables, a line each.
shape() {
  psql_ -c "select 'trigger ' || c.relname || ' ' || pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal
    union all select 'function ' || p.proname || ' ' || md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.pronamespace = 'public'::regnamespace
    union all select 'constraint ' || c.relname || ' ' || o.conname || ' ' || pg_get_constraintdef(o.oid) from pg_constraint o join pg_class c on c.oid = o.conrelid where o.connamespace = 'public'::regnamespace
    union all select 'index ' || indexdef from pg_indexes where schemaname = 'public'
    union all select 'grant ' || table_name || ' ' || grantee || ' ' || privilege_type from information_schema.role_table_grants where table_schema = 'public'" | sort
}

# The whole upgrade, as the guide has it.
upgraded() { # <label> <snapshot kind> <journal rows added> [arguments]
  snapshot "$1-before"
  journal >"$R/journal-before"
  measure "$1: before"
  date -u +%Y-%m-%dT%H:%M:%SZ >"$R/since"
  columns >"$R/columns-before"
  upgrade_once "$1" "${@:4}" || return 1
  case "$2" in up*) what_went "$1" ;; esac
  sed -nE 's/.*(verify: [0-9]+ of [0-9]+ checkpoints).*/SEEN \1/p' "$R/upgrade.log"
  snapshot "$1-after"
  journal >"$R/journal-after"
  measure "$1: after"
  journal_moved "$1" "$R/journal-before" "$R/journal-after" 0 "$3"
  data compare "$1" "$R/snap/$1-before" "$R/snap/$1-after" "$2"
  docker exec "$(cid api)" bun run apps/control-host/src/cli/cut-turn-retry-since.ts
  healthy "$1"
}

# Other servers the sessions talk to, on the installation's own network.
fake_mcp() {
  local bearer
  bearer="$(openssl rand -hex 24)"
  echo "::add-mask::$bearer"
  echo "$bearer" >>"$R/passwords"
  FAKE_MCP_BEARER="$bearer" docker run -d --name rehearsal-fake-mcp --network "${PROJECT}_default" --network-alias fake-mcp \
    -e FAKE_MCP_BEARER -v "$W/src-$FROM:/app" -w /app "$BUN_IMAGE" bun run packages/testkit/src/fake-mcp-main.ts >/dev/null
  sleep 5
  check "the fake MCP server runs" "$(docker inspect rehearsal-fake-mcp --format '{{.State.Status}}')" running
}
fake_git() { # git comes with the release's own image
  docker run -d --name rehearsal-fake-git --network "${PROJECT}_default" --network-alias fake-git \
    -e FAKE_GITHUB_APP_KEY_FILE=/tmp/key/app.pem -v "$W/src-$FROM:/app" -w /app --entrypoint bun \
    "$(jq -r .images.control_host "$R/release-$FROM.json")" run packages/testkit/src/fakes/github-main.ts fixture-app attached-app >/dev/null
  sleep 8
  check "the fake git host runs" "$(docker inspect rehearsal-fake-git --format '{{.State.Status}}')" running
}

# People, teams, agents and the sessions each of them shares.
settle_light() {
  fake_model
  people seed
  talks make
  people agents
}
settle_in() {
  fake_model
  fake_mcp
  people seed
  talks make
  people connect installed
  people agents
  talks keepsakes installed gone lapsed leaver
  people leave installed
  people departed installed old
}
shared_sessions() { # <label>
  talks start "$1" teamrun:mate:runner:workspace teamorph:unm:orphan:workspace outorph:out:orphan:workspace \
    named:mate:runner:workspace namedorph:unm:orphan:workspace pick:mate:runner:workspace \
    priv:lead:runner:private privorph:out:orphan:private
  people shares "$1"
}

ARCHIVES="(SELECT object_key, sha256, version_id, 'calls' AS kind, call_count AS n, day::text AS at FROM model_call_archives
  UNION ALL SELECT object_key, sha256, version_id, 'events', event_count, to_char(last_occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') FROM session_event_archives) a"

# The files that were moved: is the key in the bucket, with the bytes the row
# names, at the version the row names?
moved_files() { # <label> [<files lost>]
  local store n=0 same=0 pinned=0 held=0 key sha version hold
  store="$(cid localstack)"
  psql_ -c "SELECT object_key, sha256, version_id FROM $ARCHIVES ORDER BY 1" >"$R/moved-rows"
  while IFS='|' read -r key sha version; do
    [ -n "$key" ] || continue
    n=$((n + 1))
    docker exec "$store" awslocal s3api head-object --bucket claude-sessions --key "$key" --version-id "$version" >/dev/null 2>&1 </dev/null || continue
    pinned=$((pinned + 1))
    [ "$(docker exec "$store" awslocal s3 cp --quiet "s3://claude-sessions/$key" - </dev/null | sha256sum | cut -d' ' -f1)" != "$sha" ] || same=$((same + 1))
    hold="$(docker exec "$store" awslocal s3api get-object-legal-hold --bucket claude-sessions --key "$key" --version-id "$version" --query LegalHold.Status --output text 2>/dev/null </dev/null || true)"
    [ "$hold" != ON ] || held=$((held + 1))
  done <"$R/moved-rows"
  check "$1: moved files [rows, at the row's version, same bytes, held]" "$n $pinned $same $held" \
    "$n $((n - ${2:-0})) $((n - ${2:-0})) $((n - ${2:-0}))"
}

# What is gone from the bucket, in the words of the refusal.
what_is_lost() {
  local store key version kind n at
  store="$(cid localstack)"
  psql_ -c "SELECT object_key, version_id, kind, n, at FROM $ARCHIVES ORDER BY at" >"$R/moved-rows"
  while IFS='|' read -r key version kind n at; do
    docker exec "$store" awslocal s3api head-object --bucket claude-sessions --key "$key" --version-id "$version" >/dev/null 2>&1 </dev/null ||
      echo "$key $at $n $kind"
  done <"$R/moved-rows" >"$R/lost-now"
  awk '{ files++; count[$4] += $3; if (!($2 in seen)) { seen[$2]; days = days " " $2 } }
    END { printf "%d moved file(s) with %d event(s) of session records and %d model call(s), of these days (UTC):%s\n", files, count["events"], count["calls"], days }' "$R/lost-now"
}

lose_file() { # <key>
  local store version
  store="$(cid localstack)"
  version="$(psql_ -c "SELECT version_id FROM $ARCHIVES WHERE object_key = '$1'")"
  docker exec "$store" awslocal s3api put-object-legal-hold --bucket claude-sessions --key "$1" --version-id "$version" --legal-hold Status=OFF </dev/null
  docker exec "$store" awslocal s3api delete-object --bucket claude-sessions --key "$1" --version-id "$version" </dev/null >/dev/null
}

# An upgrade that stops before anything does, and says what was lost. Sets LIST.
refused_lost() { # <label> <checkpoints lost too: yes|no> [arguments]
  local label="$1" too="$2" rc=0 lost
  shift 2
  lost="$(what_is_lost)"
  stamps >"$R/stamps-before"
  (cd "$W/target" && served scripts/test-ops.sh upgrade "$R/release-new.json" "$@") >"$R/upgrade.log" 2>&1 || rc=$?
  cat "$R/upgrade.log" >>"$R/upgrades.log"
  grep -vE '^ Container ' "$R/upgrade.log" | tail -25
  stamps >"$R/stamps-after"
  check "$label: stops: exit code" "$rc" 1
  check "$label: containers stopped or started" "$(diff "$R/stamps-before" "$R/stamps-after" | grep -c '^[<>]' || true)" 0
  check "$label: says '$lost'" "$(grep -cF "$lost" "$R/upgrade.log" || true)" 1
  check "$label: speaks of lost checkpoints" "$(grep -qE 'checkpoints of [0-9]+ session' "$R/upgrade.log" && echo yes || echo no)" "$too"
  LIST="$(sed -nE 's/.*The list is in (.*\.lost)\.$/\1/p' "$R/upgrade.log" | tail -1)"
  check "$label: files on its list" "$(grep -v '^checkpoints-of' "$LIST" | sort | cut -d' ' -f1 | sha256sum | cut -c1-12)" "$(sort "$R/lost-now" | cut -d' ' -f1 | sha256sum | cut -c1-12)"
  sed -E 's/[0-9a-f]{8}-[0-9a-f-]{27}/{id}/g; s/^/LIST /' "$LIST" | head -12
  check "$label: readyz" "$(readyz_code)" 200
}

old_calls() { # <label>: what the moved calls cost, which no move may change
  echo "SEEN $1: money rows of those days: $(psql_ -c "SELECT count(*), sum(cost_usd), sum(input_tokens + output_tokens) FROM provider_usage WHERE recorded_at < now() - interval '31 days'")"
}

running_release() { # <label>
  local image which=other
  image="$(docker inspect "$(cid api)" --format '{{.Config.Image}}')"
  [ "$image" != "$(jq -r .images.control_host "$R/release-$FROM.json")" ] || which="the release before"
  [ "$image" != "$(jq -r .images.control_host "$R/release-new.json")" ] || which="the target"
  echo "SEEN $1: running $(running_names | tr '\n' ' ')"
  echo "SEEN $1: api is $which, pending.json $([ -e "$TEST_OPS_STATE_DIR/pending.json" ] && echo present || echo absent), readyz $(readyz_code)"
}

# Every container of the installation, and since when it runs.
stamps() {
  docker ps --filter "label=com.docker.compose.project=$PROJECT" --format '{{.ID}}' |
    xargs docker inspect --format '{{.Name}} {{.State.StartedAt}}' | sort
}

# The command as the guide has it. Stops nothing.
repin() { # <label> <backup folder>
  local rc=0
  stamps >"$R/stamps-before"
  (cd "$W/target" && served scripts/test-ops.sh repin-moved-calls "$2") >"$R/repin.log" 2>&1 || rc=$?
  sed 's/^/REPIN /' "$R/repin.log" | tail -12
  check "$1: exit code" "$rc" 0
  stamps >"$R/stamps-after"
  check "$1: containers stopped or started" "$(diff "$R/stamps-before" "$R/stamps-after" | grep -c '^[<>]' || true)" 0
}

# `stop` and `start` in the checkout of the release that is deployed.
gave_up() { # <label>
  local rc=0
  (cd "$W/src-$FROM" && scripts/test-ops.sh stop) >"$R/stop.log" 2>&1 || rc=$?
  grep -vE '^ Container ' "$R/stop.log" | tail -5
  check "$1: stop: exit code" "$rc" 0
  rc=0
  (cd "$W/src-$FROM" && scripts/test-ops.sh start) >"$R/start.log" 2>&1 || rc=$?
  grep -vE '^ Container ' "$R/start.log" | tail -8
  check "$1: start: exit code" "$rc" 0
  healthy "$1"
  check "$1: checkpoints left" "$(uncollected)" 0
}

# What ran so far, as if it was two months ago.
two_months_ago() {
  local early="FROM model_calls WHERE ended_at < now() - interval '60 days 12 hours'"
  psql_ -c "UPDATE model_calls SET ended_at = ended_at - interval '60 days', recorded_at = recorded_at - interval '60 days'"
  psql_ -c "UPDATE turns SET created_at = created_at - interval '60 days'"
  psql_ -c "UPDATE provider_usage SET recorded_at = recorded_at - interval '60 days'"
  # Two files of calls, one a day; and a conversation nobody touched since.
  psql_ -c "UPDATE model_calls SET ended_at = ended_at - interval '1 day', recorded_at = recorded_at - interval '1 day' WHERE exchange_id IN (SELECT exchange_id FROM model_calls ORDER BY ended_at LIMIT 8)"
  psql_ -c "UPDATE provider_usage SET recorded_at = recorded_at - interval '1 day' WHERE exchange_id IN (SELECT exchange_id $early)"
  psql_ -c "UPDATE turns SET created_at = created_at - interval '1 day' WHERE (session_id, sequence) IN (SELECT session_id, turn_sequence $early)"
  psql_ -c "UPDATE sessions SET created_at = created_at - interval '60 days', last_turn_at = last_turn_at - interval '60 days' WHERE id = '$(jq -r .id "$R/old.json")'"
}

wrong_password() {
  check "a wrong password is refused" "$(jq '.password += "x"' "$R/account.json" | curl -sS -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H 'x-requested-with: werft-web' --data @- http://127.0.0.1:3000/v1/auth/login)" 401
}

# What the last sessions' workers and the services said when a turn did not end.
why() {
  local f c
  echo "== attempts"
  psql_ -F ' | ' -c "SELECT left(session_id::text, 8), left(id, 8), state, end_reason, started_at, ended_at FROM attempts ORDER BY started_at DESC LIMIT 8"
  echo "== turns"
  psql_ -F ' | ' -c "SELECT left(session_id::text, 8), id, status FROM turns ORDER BY created_at DESC LIMIT 8"
  echo "== addresses the installation reports"
  psql_ -F ' | ' -c "SELECT component, addresses, reported_at, stopped_at FROM installation_component_addresses ORDER BY reported_at DESC LIMIT 14"
  docker network inspect "${PROJECT}_default" --format '{{range .Containers}}{{.Name}} {{.IPv4Address}}{{"\n"}}{{end}}'
  for f in $(ls -t "$R"/workers/*.log | head -4); do
    echo "== worker $(basename "$f" | cut -c1-8), $(wc -l <"$f") lines"
    { grep -E '"level":"(warn|error|fatal)"' "$f" || tail -5 "$f"; } | tail -12 | cut -c1-700
  done
  for c in egress-proxy api scheduler reconciler; do
    echo "== $c, warnings"
    docker logs "$(cid "$c")" 2>&1 | grep -E '"level":"(warn|error|fatal)"' | cut -c1-500 | tail -25 || true
  done
}

# The one checkout of the host, at another release's source commit.
checkout_at() { # <commit or tag>
  git -C "$W/target" checkout -q "$1"
  (cd "$W/target" && "$W/scripts/bun-install.sh" --frozen-lockfile >/dev/null)
  echo "the host's checkout is at $(git -C "$W/target" rev-parse --short HEAD)"
}

# What a leftover of a disabled person's costs others: rows that are not
# theirs must be as before.
others_untouched() { # <label>
  local gone="(SELECT user_id FROM memberships WHERE disabled_at IS NOT NULL)"
  check "$1: sessions held back whose person is not disabled" "$(psql_ -c "SELECT count(*) FROM sessions WHERE takeover_required_at IS NOT NULL AND created_by_user_id NOT IN $gone")" 0
  check "$1: logins ended whose person is not disabled" "$(psql_ -c "SELECT count(*) FROM web_sessions w WHERE revoked_at > '$(cat "$R/since")' AND user_id NOT IN $gone")" 0
}

# ---- the guide's section on the tables and columns that go ----
columns() {
  psql_ -c "SELECT c.table_name || '.' || c.column_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' ORDER BY 1" | LC_ALL=C sort
}
GUIDE_AT="쓰지 않는 표와 열을 DB에서 지우는 릴리스"
# <sql|bash> <n>: the section's nth block of that language, to the letter.
guide_block() {
  awk -v at="#### $GUIDE_AT" -v lang="$1" -v want="$2" '
    $0 == at { on = 1; next }
    on && /^#### / { exit }
    on && $0 == "```" lang { n++; take = (n == want); next }
    /^```$/ { take = 0 }
    take' "$W/target/apps/docs/content/docs/run-server/self-hosting/upgrade-compose.mdx"
}
# <n> <file the guide names>: the section's nth query, with its own command.
guide_query() {
  mkdir -p "$R/guide"
  guide_block sql "$1" >"$R/guide/$2"
  guide_block bash "$1" | sed "s/<postgres-container>/$(cid postgres)/" >"$R/guide/run.sh"
  check "the guide's command reads $2" "$(grep -c "< $2" "$R/guide/run.sh" || true)" 1
  (cd "$R/guide" && bash run.sh)
}
# What an upgrade took, against the list in the guide's own query.
what_went() { # <label>
  columns >"$R/columns-after"
  guide_block sql 3 | sed -n '/ARRAY\[/,/\]/p' | grep -oE "'[a-z_.]+'" | tr -d "'" | LC_ALL=C sort >"$R/told-gone"
  LC_ALL=C comm -23 "$R/columns-before" "$R/columns-after" >"$R/columns-gone"
  cut -d. -f1 "$R/columns-after" | LC_ALL=C sort -u >"$R/tables-after"
  awk -F. 'NR == FNR { left[$1]; next } { print ($1 in left) ? $0 : $1 }' "$R/tables-after" "$R/columns-gone" | LC_ALL=C sort -u >"$R/went"
  check "$1: what went [tables, columns]" "$(grep -vc '\.' "$R/went" || true) $(grep -c '\.' "$R/went" || true)" "10 16"
  check "$1: what went and the guide's list differ in" "$(diff "$R/told-gone" "$R/went" | grep '^[<>]' | tr '\n' ' ' || true)" ""
}

# Values an older release left in what goes: two columns and a table.
old_values() {
  local legacy
  legacy="$(jq -r .legacy.id "$R/expect.json")"
  psql_ -c "UPDATE provider_connections SET model_families = jsonb_build_object('claude-sonnet-5', 'sonnet') WHERE id = 'scene'"
  psql_ -c "UPDATE agents SET auto_model_migration = false WHERE id = '$legacy'"
  psql_ -c "INSERT INTO agent_pull_request_settings (agent_id, workspace_id, formatting, template) SELECT id, workspace_id, 'on', 'rehearsal template' FROM agents WHERE id = '$legacy'"
}
own_view() { psql_ -c "CREATE VIEW own_report AS SELECT id, auto_model_migration FROM agents"; }
OWN_VIEW="rule _RETURN on view own_report|column auto_model_migration of table agents"
guide_finds() { # <label>: the three queries, over old_values and own_view
  local out="$R/guide/old-values.txt"
  check "$1: count.sql" "$(guide_query 1 count.sql | grep -v '^CHECK ' | tr '\n' ' ')" \
    "agent_pull_request_settings|1 agents.auto_model_migration|1 provider_connections.model_families|1 "
  guide_query 2 take-out.sql
  check "$1: take-out.sql: lines" "$(wc -l <"$out" | tr -d ' ')" 3
  check "$1: take-out.sql: has the three values" \
    "$(grep -c 'rehearsal template' "$out") $(grep -c '"claude-sonnet-5": "sonnet"' "$out") $(grep -c '"auto_model_migration": false' "$out")" "1 1 1"
  find_own "$1" "$OWN_VIEW "
}
find_own() { # <label> <wanted>
  check "$1: find-own.sql" "$(guide_query 3 find-own.sql | grep -v '^CHECK ' | tr '\n' ' ')" "$2"
}

# "Make sure the servers and workers are all of the new release", to the letter.
all_new() { # <label>
  local rest
  (cd "$W/target" && served scripts/test-ops.sh status) >"$R/status.log" 2>&1
  rest="$(grep -v '^release:' "$R/status.log")"
  cut -c1-260 <<<"$rest"
  sed -n 's/^release: //p' "$R/status.log" | jq -Sc .images >"$R/status-images"
  check "$1: status: images of the release line" "$(cat "$R/status-images")" "$(jq -Sc .images "$R/release-new.json")"
  check "$1: status: UNFINISHED lines" "$(grep -c '^UNFINISHED upgrade to:' "$R/status.log" || true)" 0
  grep -oE 'ghcr\.io/[^ ]+' <<<"$rest" | sort | uniq -c | sed 's/^/SEEN status table image: /' || true
  jq -r '.images[]' "$R/release-new.json" >"$R/new-images"
  check "$1: status: Werft's images in its table that the release file does not name" \
    "$( (grep -oE 'ghcr\.io/[^ ]+' <<<"$rest" || echo none-shown) | sort -u | grep -vcxF -f "$R/new-images" || true)" 0
}

# The same upgrade where migrate has to stop.
try_upgrade() { (cd "$W/target" && served scripts/test-ops.sh upgrade "$R/release-new.json" "$@") >"$R/upgrade.log" 2>&1; }
stopped_at_migrate() { # <label> <words migrate says>
  local rc=0 was
  was="$(journal | wc -l | tr -d ' ')"
  try_upgrade || rc=$?
  if [ "$rc" = 3 ] && approval_of "$1" "$R/upgrade.log"; then
    rc=0
    try_upgrade --approve-sessions "$APPROVE" || rc=$?
  fi
  cat "$R/upgrade.log" >>"$R/upgrades.log"
  docker logs "$(cid migrate)" >"$R/migrate.log" 2>&1 || true
  grep -vE '^ Container ' "$R/upgrade.log" | tail -20 | cut -c1-400
  check "$1: it stops: exit code" "$rc" 1
  check "$1: migrate says '$2'" "$(cat "$R/migrate.log" "$R/upgrade.log" | grep -q "$2" && echo yes || echo no)" yes
  echo "SEEN $1: migrations applied before it: $(($(journal | wc -l) - was))"
  running_release "$1"
}

# What this release needs besides; its functions replace those above.
. "$W/.github/upgrade-rehearsal/lib-next.sh"
