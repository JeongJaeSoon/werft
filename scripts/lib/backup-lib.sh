#!/usr/bin/env bash
# Shared by scripts/backup.sh, scripts/restore.sh and scripts/verify-restore.sh.
# PostgreSQL and git run inside the compose containers, so the host needs
# docker (compose v2.24.6+, for `!override` over an include), git, jq, a
# sha256 tool, and this checkout's bun: every S3 call goes through the
# production adapter on the host (`object_store`, `checkpoint_pins`), so the
# store can be the project's LocalStack or any S3-compatible one.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="${REPO_ROOT}/infra/compose.yml"
RESTORE_OVERRIDE="${REPO_ROOT}/infra/compose.restore.yml"
MIGRATIONS_DIR="${REPO_ROOT}/packages/db/migrations"
BACKUP_MANIFEST_VERSION=1

# Exit codes shared by the three scripts so a caller can tell refusals apart.
EXIT_USAGE=2
EXIT_SCHEMA_MISMATCH=3
EXIT_TARGET_NOT_EMPTY=4
EXIT_VERIFY_FAILED=5

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "error: $*"; exit 1; }

require_tools() {
  local tool
  for tool in "$@"; do
    command -v "$tool" >/dev/null 2>&1 || die "missing required tool: $tool"
  done
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

sha256_stdin() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | cut -d' ' -f1
  else
    shasum -a 256 | cut -d' ' -f1
  fi
}

# `compose <project> args...`: the base file only, for a running installation.
compose() {
  local project="$1"
  shift
  docker compose -p "$project" -f "$COMPOSE_FILE" "$@"
}

# Same, with the restore override layered on. Port and network variables come
# from the caller's environment (restore.sh exports them).
compose_restore() {
  local project="$1"
  shift
  docker compose -p "$project" -f "$COMPOSE_FILE" -f "$RESTORE_OVERRIDE" "$@"
}

# The image each service ran, as manifest JSON. api/worker/scheduler are
# not_built until the installation runs them. Restore does not need them;
# tests/e2e/restore-resume.sh compares the worker's here with the image of the
# worker that produced the checkpoint.
manifest_images() {
  local project="$1" images='{}' service cid image image_id digests entry
  for service in postgres localstack egress-proxy api worker scheduler; do
    cid="$(compose "$project" ps -aq "$service" 2>/dev/null | sed -n 1p || true)"
    if [ -n "$cid" ]; then
      image="$(docker inspect -f '{{.Config.Image}}' "$cid")"
      image_id="$(docker inspect -f '{{.Image}}' "$cid")"
      digests="$(docker image inspect -f '{{join .RepoDigests ","}}' "$image_id" 2>/dev/null || true)"
      entry="$(jq -n --arg image "$image" --arg id "$image_id" --arg digests "$digests" \
        '{status: "present", image: $image, id: $id, repo_digests: ($digests | split(",") | map(select(. != "")))}')"
    else
      # Left explicit rather than omitted: a later image build must not be
      # written back here as if it had produced this backup.
      entry='{"status": "not_built", "image": null, "id": null, "repo_digests": []}'
    fi
    images="$(printf '%s' "$images" | jq --arg s "$service" --argjson e "$entry" '. + {($s): $e}')"
  done
  printf '%s' "$images"
}

# manifest.json from backup.sh's variables, on stdout.
backup_manifest() {
  jq -n \
    --argjson version "$BACKUP_MANIFEST_VERSION" \
    --arg created_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg source_project "$PROJECT" \
    --arg source_commit "$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)" \
    --argjson source_dirty "$([ -z "$(git -C "$REPO_ROOT" status --porcelain 2>/dev/null)" ] && echo false || echo true)" \
    --arg pg_version "$PG_VERSION" \
    --arg head_tag "$HEAD_TAG" \
    --argjson applied "$APPLIED_JSON" \
    --arg pg_db "$PG_DB" \
    --arg pg_user "$PG_USER" \
    --arg store "$OBJECT_STORE" \
    --arg bucket "$BUCKET" \
    --arg endpoint "$ENDPOINT" \
    --argjson object_count "$OBJECT_COUNT" \
    --argjson images "$IMAGES_JSON" \
    '{
      version: $version,
      created_at: $created_at,
      source: { project: $source_project, checkout_commit: $source_commit, checkout_dirty: $source_dirty },
      schema: { head_tag: $head_tag, applied: $applied },
      db: { name: $pg_db, user: $pg_user, file: "db.sql", server: $pg_version },
      objects: { store: $store, bucket: $bucket, endpoint: $endpoint, count: $object_count, dir: "objects" },
      images: $images
    }'
}

# The value of one environment variable inside a running service container,
# so scripts never guess POSTGRES_USER/POSTGRES_DB from the host environment.
container_env() {
  local project="$1" service="$2" name="$3"
  # `exec -T` forwards the caller's stdin; without the redirect this would
  # swallow the dump a caller is about to feed to psql.
  compose "$project" exec -T "$service" sh -c "printf '%s' \"\$$name\"" </dev/null
}

psql_in() {
  local project="$1"
  shift
  local user db
  user="$(container_env "$project" postgres POSTGRES_USER)"
  db="$(container_env "$project" postgres POSTGRES_DB)"
  compose "$project" exec -T postgres psql -v ON_ERROR_STOP=1 -X -q -U "$user" -d "$db" "$@"
}

# The container addresses an installation reported are refused to private
# connections for five minutes, whoever has them by then. This forgets them
# where no container of it is up; nothing private is opened until every
# component of the new ones has reported. An app the scripts cannot see (on
# another host, in another project) shows as a connection, and then the rows
# stay. The lock is taken first: whoever connects after the look waits and
# writes its row into the emptied table.
FORGET_ADDRESSES_SQL="BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE installation_component_addresses, installation_host_addresses IN ACCESS EXCLUSIVE MODE;
DO \$\$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_stat_activity
             WHERE datname = current_database() AND pid <> pg_backend_pid()
               AND coalesce(backend_type, 'client backend') = 'client backend') THEN
    RAISE EXCEPTION 'the database has another connection';
  END IF;
  DELETE FROM installation_component_addresses;
  DELETE FROM installation_host_addresses;
END \$\$;
COMMIT;"

# `forget_addresses <psql command>`: runs it, a few times since a health check
# or a psql just gone may still show. Never fails: the rows that stay run out
# by themselves.
forget_addresses() {
  local said="" attempt
  for attempt in 1 2 3; do
    [ "$attempt" = 1 ] || sleep 1
    said="$("$@" <<<"$FORGET_ADDRESSES_SQL" 2>&1)" && return 0
  done
  log "the addresses of the earlier containers were not cleared (${said//$'\n'/ }); a private connection to one of them can be refused for up to 5 minutes"
}

# The published host port of one service's container port, as a number.
published_port() {
  local project="$1" service="$2" port="$3" found
  found="$(compose "$project" port "$service" "$port" </dev/null)" || return 1
  printf '%s' "${found##*:}"
}

# Where the checkpoint objects live, for `with_object_store`: `localstack`,
# the compose project's own LocalStack, or `env`, the store the caller's
# environment names. Each script sets it from --object-store.
OBJECT_STORE=localstack

# `set_object_store <mode>`: validates and sets OBJECT_STORE.
set_object_store() {
  case "$1" in
    localstack|env) OBJECT_STORE="$1" ;;
    *) die "--object-store must be localstack or env, not '$1'" ;;
  esac
}

# The value of one environment variable a service container was created
# with, read from the daemon rather than from inside the container. Fails
# when the service has no container.
inspect_env() {
  local project="$1" service="$2" name="$3" cid
  cid="$(compose "$project" ps -aq "$service" </dev/null | sed -n 1p)"
  [ -n "$cid" ] || return 1
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$cid" | sed -n "s/^${name}=//p" | sed -n 1p
}

# `with_object_store <project> <bucket> <command> [args]`: runs the command
# with S3_BUCKET and the AWS_* settings of $OBJECT_STORE. `localstack` is the
# project's LocalStack on its published port, with the credentials the
# container was started with. `env` is the caller's own AWS_REGION,
# AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_ENDPOINT_URL, the
# variables the API reads; no AWS_ENDPOINT_URL means AWS S3 itself.
with_object_store() {
  local project="$1" bucket="$2" name port region key_id key
  shift 2
  if [ "$OBJECT_STORE" = env ]; then
    for name in AWS_REGION AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
      [ -n "${!name:-}" ] || die "--object-store env needs $name in the environment"
    done
    S3_BUCKET="$bucket" "$@"
    return
  fi
  port="$(published_port "$project" localstack 4566)" || die "localstack of '$project' publishes no port"
  region="$(inspect_env "$project" localstack AWS_DEFAULT_REGION)" || die "project '$project' has no localstack container"
  key_id="$(inspect_env "$project" localstack AWS_ACCESS_KEY_ID)" || die "project '$project' has no localstack container"
  key="$(inspect_env "$project" localstack AWS_SECRET_ACCESS_KEY)" || die "project '$project' has no localstack container"
  AWS_ENDPOINT_URL="http://127.0.0.1:${port}" AWS_REGION="$region" \
    AWS_ACCESS_KEY_ID="$key_id" AWS_SECRET_ACCESS_KEY="$key" \
    S3_BUCKET="$bucket" "$@"
}

# The endpoint `with_object_store` hands the CLIs, empty for AWS S3; recorded
# in the backup so a restore can refuse the source's own bucket.
object_store_endpoint() {
  with_object_store "$1" "$2" sh -c 'printf "%s" "${AWS_ENDPOINT_URL:-${AWS_ENDPOINT_URL_S3:-}}"'
}

# `bun_script <script> [args]`: this checkout's bun on the host. bun leaves
# the pipes it wrote to non-blocking. Handed the caller's own stdout or
# stderr, and the caller merging them into one pipe (`2>&1 |`), the script's
# next write larger than the pipe has room for fails with EAGAIN and the
# whole run exits 1. So bun only ever gets descriptors of its own: a file for
# stdout, a pipe that cat drains for stderr.
bun_script() {
  local out status=0
  out="$(mktemp)"
  if bun run "$@" </dev/null >"$out" 2> >(cat >&2); then
    status=0
  else
    status=$?
  fi
  cat "$out"
  rm -f "$out"
  return "$status"
}

# `object_store <project> <bucket> <command> [args]`: one step of
# scripts/lib/object-store-cli.ts against the chosen store.
object_store() {
  local project="$1" bucket="$2"
  shift 2
  with_object_store "$project" "$bucket" bun_script "${REPO_ROOT}/scripts/lib/object-store-cli.ts" "$@"
}

# `checkpoint_pins <project> <bucket> <command> [args]`: runs
# scripts/lib/checkpoint-pins-cli.ts against the project's published
# postgres port, with the credentials that container was started with, and
# the chosen store. It is the one step that needs the production codec,
# which only this checkout's bun has. SETTINGS_PG_PASSWORD, which test-ops.sh
# exports for its own project once the database took it, goes before the
# container's: a container keeps the password it was made with.
checkpoint_pins() {
  local project="$1" bucket="$2"
  shift 2
  local pg_port pg_user pg_db pg_password
  pg_port="$(published_port "$project" postgres 5432)" || die "postgres of '$project' publishes no port"
  pg_user="$(container_env "$project" postgres POSTGRES_USER)"
  pg_db="$(container_env "$project" postgres POSTGRES_DB)"
  pg_password="$(container_env "$project" postgres POSTGRES_PASSWORD)"
  [ -z "${SETTINGS_PG_PASSWORD:-}" ] || pg_password="$SETTINGS_PG_PASSWORD"
  DATABASE_URL="postgresql://$(uri_escape "$pg_user"):$(uri_escape "$pg_password")@127.0.0.1:${pg_port}/$(uri_escape "$pg_db")" \
    with_object_store "$project" "$bucket" bun_script "${REPO_ROOT}/scripts/lib/checkpoint-pins-cli.ts" "$@"
}

uri_escape() {
  jq -rn --arg value "$1" '$value | @uri'
}

# `expected_migrations <applied>`: the migrations this checkout expects of the
# database that recorded <applied>, a JSON list of {hash, when} by time. One
# `<hash> <when> <tag>` per line in the order they ran: the baseline, or what it
# replaced where the database is older than it, then the later ones. The hash is
# sha256 of the whole SQL file, which is what drizzle.__drizzle_migrations
# records (see packages/db/src/migration-journal.ts), so it compares directly
# with a dump.
expected_migrations() {
  local baseline="${MIGRATIONS_DIR}/baseline.json" first when tag
  [ -r "$baseline" ] || die "migration list not found: $baseline"
  first="$(printf '%s' "$1" | jq -r '.[0].when // empty')"
  ls "$MIGRATIONS_DIR" | LC_ALL=C sort | jq -rR 'capture("^(?<tag>(?<at>[0-9]{14})_.*)\\.sql$")
    | "\(.at | strptime("%Y%m%d%H%M%S") | mktime * 1000) \(.tag)"' \
    | while read -r when tag; do
      if [ "$tag" = "$(jq -r .tag "$baseline")" ] && [ "${first:-$when}" -lt "$when" ]; then
        jq -r '.migrations[] | "\(.hash) \(.when) \(.tag)"' "$baseline"
      else
        printf '%s %s %s\n' "$(sha256_file "${MIGRATIONS_DIR}/${tag}.sql")" "$when" "$tag"
      fi
    done
}

# Refuses a backup whose applied migration list is not exactly this checkout's.
# Older backups are refused too: restore is meant to reproduce a known state,
# and running migrations against restored data is a separate, deliberate step.
# Prints the verdict; returns EXIT_SCHEMA_MISMATCH.
schema_check() {
  local manifest="$1"
  [ -r "$manifest" ] || die "manifest not found: $manifest"
  local version
  version="$(jq -r '.version // empty' "$manifest")"
  if [ "$version" != "$BACKUP_MANIFEST_VERSION" ]; then
    log "schema: manifest version '${version:-missing}' is not ${BACKUP_MANIFEST_VERSION}"
    return "$EXIT_SCHEMA_MISMATCH"
  fi
  local applied expected
  applied="$(jq -r '.schema.applied[] | "\(.hash) \(.when)"' "$manifest")"
  expected="$(expected_migrations "$(jq -c .schema.applied "$manifest")")"
  if [ "$applied" = "$(printf '%s\n' "$expected" | cut -d' ' -f1,2)" ]; then
    log "schema: backup matches checkout head $(jq -r '.schema.head_tag' "$manifest")"
    return 0
  fi
  log "schema: backup applied migrations differ from this checkout"
  log "schema: backup head = $(jq -r '.schema.head_tag // "?"' "$manifest") ($(printf '%s\n' "$applied" | grep -c . || true) applied)"
  log "schema: checkout head = $(printf '%s\n' "$expected" | tail -n1 | cut -d' ' -f3) ($(printf '%s\n' "$expected" | wc -l | tr -d ' ') expected)"
  diff <(printf '%s\n' "$expected" | cut -d' ' -f1,2) <(printf '%s\n' "$applied") >&2 || true
  return "$EXIT_SCHEMA_MISMATCH"
}

# `unbundle_chain <bare-repository> <commit> <bundle>...`: a checkpoint's
# bundles, oldest first, fetched into one empty repository the way a restore
# stacks them. An incremental bundle needs commits only an earlier
# one carries, so none after the first verifies on its own. The last bundle's
# refs/checkpoint/worktree, peeled, must be <commit>: that is what a restore
# checks out. It may be an annotated tag over a commit an earlier bundle
# carries, when the capture changed nothing, so the bundle's header
# never lists <commit> itself. That is the worktree part of the rule finalize
# and a worker restore apply to the last bundle's refs, `checkpointBundleRefs`
# in packages/runtime-core/src/checkpoint-bundle.ts; a bundle that
# rule refuses never commits. Paths must be absolute. Says on stdout which
# bundle git refused and fails.
unbundle_chain() {
  local repository="$1" commit="$2"
  shift 2
  local count=$# index=0 bundle worktree
  if [ "$count" -eq 0 ]; then
    echo "no bundle to verify"
    return 1
  fi
  for bundle in "$@"; do
    index=$((index + 1))
    if ! git -C "$repository" bundle verify "$bundle" >/dev/null 2>&1; then
      echo "bundle $index of $count: git bundle verify rejected it after the $((index - 1)) before it"
      return 1
    fi
    # No auto maintenance: it runs detached after the fetch and can still be
    # writing into the repository when the caller removes it.
    if ! git -C "$repository" -c fetch.fsckObjects=true -c maintenance.auto=false -c gc.auto=0 \
      fetch --quiet --no-write-fetch-head \
      "$bundle" "refs/*:refs/chain/$index/*" >/dev/null 2>&1; then
      echo "bundle $index of $count: git fetch refused it"
      return 1
    fi
  done
  if ! worktree="$(git -C "$repository" rev-parse --verify --quiet "refs/chain/$count/checkpoint/worktree^{commit}")"; then
    echo "the last bundle has no refs/checkpoint/worktree"
    return 1
  fi
  if [ "$worktree" != "$commit" ]; then
    echo "the last bundle's refs/checkpoint/worktree is $worktree, not $commit"
    return 1
  fi
}

is_commit_id() {
  [[ "$1" =~ ^[0-9a-f]{40}$ ]]
}

# `unbundle_light_chain <bare-repository> <commit> <needs> <bundle>...`: what
# `unbundle_chain` asks of a version 3 checkpoint, whose bundles leave out the
# history the session's remote has. git cannot fetch such a bundle: its header
# lists as prerequisites commits the receiver lacks (their folders are in the
# pack, their files are not), and a fetch fsck-ing links would hunt for those
# files. So the bundles are opened here, without the remote, in three steps.
# Each header's prerequisites must be one of <needs> (the manifest's
# workspace.remoteBase.needs, one per line) or a ref tip of an earlier bundle.
# Each pack goes through `index-pack --fsck-objects`, never `--strict`, which
# would look for the files left out on purpose. Last, <needs> become the
# repository's shallow boundary, and every object the refs reach before they
# reach <needs> must be there. A bundle missing any one of them fails. Says
# on stdout which bundle was refused and fails.
unbundle_light_chain() {
  local repository="$1" commit="$2" needs="$3"
  shift 3
  local count=$# index=0 bundle pack line oid name ended
  local offered="$needs" refs prerequisites worktree roots="${repository}/light-roots"
  if [ "$count" -eq 0 ]; then
    echo "no bundle to verify"
    return 1
  fi
  [ -n "$needs" ] || { echo "a light checkpoint names no remote base"; return 1; }
  while IFS= read -r oid; do
    is_commit_id "$oid" || { echo "the remote base lists '$oid', which is no commit id"; return 1; }
  done <<< "$needs"
  for bundle in "$@"; do
    index=$((index + 1))
    pack="${repository}/light-${index}.pack"
    refs=""
    prerequisites=""
    ended=""
    # The header is read line by line off the file, which stays open for the
    # cat that copies the pack after it.
    {
      IFS= read -r line || line=""
      case "$line" in
        "# v2 git bundle"|"# v3 git bundle") ;;
        *) echo "bundle $index of $count: not a git bundle"; return 1 ;;
      esac
      while IFS= read -r line; do
        if [ -z "$line" ]; then
          ended=1
          break
        fi
        case "$line" in
          @*) ;;
          -*) line="${line#-}"; prerequisites="${prerequisites}${line%% *}"$'\n' ;;
          *) refs="${refs}${line}"$'\n' ;;
        esac
      done
      if [ -n "$ended" ]; then
        cat > "$pack"
      fi
    } < "$bundle"
    if [ -z "$ended" ]; then
      echo "bundle $index of $count: not a git bundle"
      return 1
    fi
    while IFS= read -r oid; do
      [ -n "$oid" ] || continue
      if ! is_commit_id "$oid" || ! grep -qxF -- "$oid" <<< "$offered"; then
        echo "bundle $index of $count: needs $oid, which neither the remote base nor an earlier bundle offers"
        return 1
      fi
    done <<< "$prerequisites"
    if [ -z "$refs" ]; then
      echo "bundle $index of $count: offers no ref"
      return 1
    fi
    if ! git -C "$repository" -c maintenance.auto=false -c gc.auto=0 \
      index-pack --stdin --fsck-objects < "$pack" >/dev/null 2>&1; then
      echo "bundle $index of $count: git index-pack refused its pack"
      return 1
    fi
    rm -f "$pack"
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      oid="${line%% *}"
      name="${line#* }"
      is_commit_id "$oid" || { echo "bundle $index of $count: its ref '$line' has no object id"; return 1; }
      case "$name" in refs/*) ;; *) continue ;; esac
      if ! git -C "$repository" update-ref "refs/chain/$index/${name#refs/}" "$oid" >/dev/null 2>&1; then
        echo "bundle $index of $count: its pack has no object $oid for $name"
        return 1
      fi
      offered="${offered}"$'\n'"${oid}"
    done <<< "$refs"
  done
  printf '%s\n' "$needs" > "${repository}/shallow"
  {
    git -C "$repository" for-each-ref --format='%(objectname)' refs/chain
    while IFS= read -r oid; do printf '^%s\n' "$oid"; done <<< "$needs"
  } > "$roots"
  if ! git -C "$repository" rev-list --objects --quiet --stdin < "$roots" >/dev/null 2>&1; then
    echo "the bundles lack an object between their refs and the remote base"
    return 1
  fi
  if ! worktree="$(git -C "$repository" rev-parse --verify --quiet "refs/chain/$count/checkpoint/worktree^{commit}")"; then
    echo "the last bundle has no refs/checkpoint/worktree"
    return 1
  fi
  if [ "$worktree" != "$commit" ]; then
    echo "the last bundle's refs/checkpoint/worktree is $worktree, not $commit"
    return 1
  fi
}

# `unbundle_checkpoint <bare-repository> <manifest> <bundle>...`: the chain a
# manifest names, judged the way its version asks: a version 3 manifest (it
# names a remote base) by `unbundle_light_chain`, any other by `unbundle_chain`.
unbundle_checkpoint() {
  local repository="$1" manifest="$2" commit needs
  shift 2
  commit="$(jq -r '.workspace.gitCommit' "$manifest")"
  if jq -e '.workspace.remoteBase != null' "$manifest" >/dev/null; then
    needs="$(jq -r '.workspace.remoteBase.needs[]' "$manifest")"
    unbundle_light_chain "$repository" "$commit" "$needs" "$@"
  else
    unbundle_chain "$repository" "$commit" "$@"
  fi
}

# True when the compose project already owns any container, volume or network.
# Restore never reuses one: an existing project means existing data. A daemon
# that cannot be asked is a failure, not an empty project.
project_has_resources() {
  local project="$1" found
  found="$(docker ps -aq --filter "label=com.docker.compose.project=${project}")" || die "docker ps failed; cannot tell whether project '$project' exists"
  [ -z "$found" ] || return 0
  found="$(docker volume ls -q --filter "label=com.docker.compose.project=${project}")" || die "docker volume ls failed; cannot tell whether project '$project' exists"
  [ -z "$found" ] || return 0
  found="$(docker network ls -q --filter "label=com.docker.compose.project=${project}")" || die "docker network ls failed; cannot tell whether project '$project' exists"
  [ -z "$found" ] || return 0
  return 1
}

# Every regular file under $1 except the root SHA256SUMS itself (an S3 key
# may well be named SHA256SUMS), relative paths, sorted.
bundle_inventory() {
  (cd "$1" && find . -type f ! -path ./SHA256SUMS -print | sed 's#^\./##' | LC_ALL=C sort)
}

# Writes SHA256SUMS over the inventory, so a bundle that was copied around
# can be checked before restore.
write_checksums() {
  local dir="$1"
  bundle_inventory "$dir" | while read -r file; do
    printf '%s  %s\n' "$(sha256_file "${dir}/${file}")" "$file"
  done > "${dir}/SHA256SUMS"
}

# Every listed file must hash as listed, and the inventory must be exactly
# the listed paths: a file added after the fact (a bundle restore would
# clone, say) is as much a modification as a changed byte.
verify_checksums() {
  local dir="$1"
  [ -r "${dir}/SHA256SUMS" ] || die "SHA256SUMS missing in $dir"
  (
    cd "$dir"
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum --quiet -c SHA256SUMS
    else
      shasum -a 256 -s -c SHA256SUMS
    fi
  ) || return 1
  local listed
  listed="$(sed 's/^[0-9a-f]*  //' "${dir}/SHA256SUMS" | LC_ALL=C sort)"
  if [ "$listed" != "$(bundle_inventory "$dir")" ]; then
    log "checksums: files present differ from SHA256SUMS"
    diff <(printf '%s\n' "$listed") <(bundle_inventory "$dir") >&2 || true
    return 1
  fi
}
