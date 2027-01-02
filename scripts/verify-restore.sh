#!/usr/bin/env bash
# Checks that a (restored) installation's checkpoint pointers still name the
# bytes they were committed against.
#
# For every row of `checkpoints`: the manifest is downloaded at
# manifest_version and its sha256 compared with manifest_sha256; the manifest
# is then opened and every object it pins (workspace bundle, untracked files,
# transcript parts of root and subagents) is downloaded at the version it
# names and compared the same way; every one of those versions must carry a
# legal hold, and the row must say versions_held; the bundles are finally
# fetched into one empty repository, workspace.baseBundles oldest first and
# then workspace.bundle, and the last must offer workspace.gitCommit as a ref
# tip. A version 3 manifest's bundles leave out the history its remote has, so
# they are opened without the remote and must reach workspace.remoteBase.needs
# with every object present (unbundle_light_chain in scripts/lib/backup-lib.sh).
# Rows that are the session's current pointer (sessions.checkpoint_revision)
# are marked `pointer`. Last, the restored API's own path is asked: its
# `locked` startup bucket check and a restore plan for every pointer.
#
# --image <worker image> asks each plan as a worker of that image would: its
# engine, SDK and CLI versions, and the profile digest its own code computes
# from the claim the API would hand the session, built from the session row
# and the database's settings. A pointer sealed under another
# build, or under a digest the image no longer computes, fails as
# incompatible. Without --image each plan is asked with the checkpoint's own
# runtime, and the image check is printed as SKIP.
#
# --restorable-runtimes <file> (with --image, not --record) asks the plans as
# a worker of that image whose release names the earlier SDK and CLI builds
# in <file> (a JSON array of {sdkVersion, cliVersion}) as ones it resumes: a
# pointer sealed under one of them is held to its own build, as the
# scheduler launches it on that image.
#
# --record (with --image) writes one checkpoint_restore_check row per live
# checkpoint of the image's engine build: ok, mismatch or error, bound to the
# manifest sha256 it read and the image's content id. A checkpoint a pointer
# names is judged by its restore plan; the others by whether their digest is
# one the image offers for the session. One sealed on another engine build is
# left for the image of that build, so run once per retained image.
# assert_checkpoint_restore_verified(retained) (migration 0255) then passes only
# when every live checkpoint's latest check by one of the retained images is ok;
# the migration that deletes the profile tables calls it with their content ids.
#
# --read <file> keeps in <file>, empty the first time, which versions were read
# whole and found held, and which checkpoints and plans passed on them. A later
# run handed the same file asks only what is new or what the store no longer
# lists as it did (scripts/lib/read-objects.ts). `upgrade` checks once with the
# writers up and once with them stopped, and only the second costs downtime.
#
# An output file (out/) that is not in the store is a NOTE line, no failure:
# nothing restores from one, and only its download is lost.
#
# Exit 0 when every row passes, 5 when any fails. A database with no
# checkpoints passes with a warning: there was nothing to disagree.
#
# --object-store localstack (default) reads the project's LocalStack; env
# reads the store the environment names, as scripts/restore.sh does.
#
# Usage: scripts/verify-restore.sh --project <project> [--bucket claude-sessions]
#                                  [--object-store localstack|env]
#                                  [--image <worker image> [--record | --restorable-runtimes <file>]]
#                                  [--read <file>]

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/backup-lib.sh"

PROJECT=""
BUCKET=claude-sessions
IMAGE=""
RECORD=""
RESTORABLE=""
READ=""

usage() {
  sed -n '2,62p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit "$EXIT_USAGE"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT="$2"; shift 2 ;;
    --bucket) BUCKET="$2"; shift 2 ;;
    --object-store) set_object_store "$2"; shift 2 ;;
    --image) [ -n "${2:-}" ] || usage; IMAGE="$2"; shift 2 ;;
    --record) RECORD=1; shift ;;
    --restorable-runtimes) [ -n "${2:-}" ] || usage; RESTORABLE="$2"; shift 2 ;;
    --read) [ -n "${2:-}" ] || usage; READ="$2"; shift 2 ;;
    -h|--help) usage ;;
    *) log "unknown argument: $1"; usage ;;
  esac
done
[ -n "$PROJECT" ] || usage
require_tools docker jq git bun
[ -z "$RECORD" ] || [ -n "$IMAGE" ] || die "--record needs --image: only a worker image can say whether it restores a checkpoint"
[ -z "$RESTORABLE" ] || [ -n "$IMAGE" ] || die "--restorable-runtimes needs --image: the builds are the ones that image resumes"
[ -z "$RESTORABLE" ] || [ -z "$RECORD" ] || die "--restorable-runtimes is for the upgrade gate's plans; --record keeps each image's verdict on its own build"
[ -z "$RESTORABLE" ] || [ -r "$RESTORABLE" ] || die "--restorable-runtimes file $RESTORABLE not found"
[ -z "$READ" ] || [ -w "$READ" ] || die "--read file $READ not found"
PLANS_ARGS=()
if [ -n "$IMAGE" ]; then
  log "verify: plans asked for image $IMAGE with the database's settings"
  PLANS_ARGS=(--image "$IMAGE")
  [ -z "$RECORD" ] || PLANS_ARGS+=(--record)
  [ -z "$RESTORABLE" ] || PLANS_ARGS+=(--restorable-runtimes "$RESTORABLE")
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
if [ -z "$READ" ]; then
  READ="$WORK/read"
  : > "$READ"
fi

FAILED=0

fail() {
  FAILED=$((FAILED + 1))
  printf 'FAIL %s\n' "$*"
}

# Every session pointer first (left join, so a pointer whose checkpoints row
# is missing still comes out, with empty ref and hash), then the historical
# rows the pointer does not name. A pointer whose checkpoint was collected is
# left out, like any collected row: its objects were given up (a start that
# found the bucket empty), nothing restores from it, and reading it would
# only fail the check for every other session. So is a session no restore
# brings back (UNRESTORABLE_SESSIONS_SQL in scripts/lib/checkpoint-pins.ts):
# the restore left its rows unpinned for the next purge run. One deleted past
# its restore days with a decision still open is put back by the cleanup and
# read like any other; DEFER_REASON is SESSION_DEFER_REASON_SQL
# (packages/db/src/sessions/cleanup-sweep.ts) as it reads.
DEFER_REASON="CASE
  WHEN s.task_closing IS NULL AND s.admission_state = 'recovery_required'
    THEN 'recovery_required'
  END"
UNRESTORABLE="EXISTS (SELECT 1 FROM session_cleanups k WHERE k.session_id = s.id
         AND (k.state = 'purging' OR (k.state = 'deleted'
           AND s.admission_state = 'closed'
           AND k.purge_after <= now() AND ($DEFER_REASON) IS NULL)))"
QUERY="SELECT s.id, s.checkpoint_revision, coalesce(c.manifest_ref, ''), coalesce(c.manifest_sha256, ''),
              coalesce(c.manifest_version, ''), coalesce(c.versions_held, false), 1
       FROM sessions s LEFT JOIN checkpoints c
         ON c.session_id = s.id AND c.revision = s.checkpoint_revision
       WHERE s.checkpoint_revision IS NOT NULL AND c.collected_at IS NULL AND NOT $UNRESTORABLE
       UNION ALL
       SELECT c.session_id, c.revision, c.manifest_ref, c.manifest_sha256,
              coalesce(c.manifest_version, ''), c.versions_held, 0
       FROM checkpoints c JOIN sessions s ON s.id = c.session_id
       WHERE s.checkpoint_revision IS DISTINCT FROM c.revision AND c.collected_at IS NULL AND NOT $UNRESTORABLE
       ORDER BY 1, 2"
SKIPPED="$(psql_in "$PROJECT" -Atc "SELECT count(*) FROM sessions s WHERE $UNRESTORABLE
  AND EXISTS (SELECT 1 FROM checkpoints c WHERE c.session_id = s.id AND c.collected_at IS NULL)")" \
  || die "could not count the sessions no restore brings back in project '$PROJECT'"
[ "$SKIPPED" = 0 ] || echo "SKIP $SKIPPED session(s) no restore brings back (being purged, or deleted past their restore days); the next purge run finishes them"
# Read the rows up front: a query that fails inside a process substitution
# would look like an empty database and let the run exit 0.
ROWS_TEXT="$(psql_in "$PROJECT" -Atc "$QUERY")" || die "could not read checkpoints from project '$PROJECT'"
ROWS="$(printf '%s' "$ROWS_TEXT" | grep -c . || true)"
printf '%s\n' "$ROWS_TEXT" > "$WORK/rows"
# The output files deleted once their days were over, which a manifest still
# names: DELETED_OUTPUTS_SQL in scripts/lib/checkpoint-pins.ts as it reads. A
# database of an earlier release has no such table.
DELETED_OUTPUTS="SELECT DISTINCT object_key FROM checkpoint_output_expiries WHERE deleted_at IS NOT NULL ORDER BY 1"
: > "$WORK/deleted-outputs"
HAS_ENDS="$(psql_in "$PROJECT" -Atc "SELECT to_regclass('checkpoint_output_expiries') IS NOT NULL")" \
  || die "could not look for the ends of output files in project '$PROJECT'"
if [ "$HAS_ENDS" = t ]; then
  psql_in "$PROJECT" -Atc "$DELETED_OUTPUTS" > "$WORK/deleted-outputs" \
    || die "could not read the deleted output files from project '$PROJECT'"
fi

# The FAIL lines of a step count, and a step that stopped partway fails
# whatever it printed before. An exit of <own verdict> with a FAIL line is the
# step's answer, already counted.
count_step() {
  local what="$1" output="$2" status="$3" verdict="${4:-0}" fails
  [ -z "$output" ] || printf '%s\n' "$output"
  fails="$(printf '%s\n' "$output" | grep -c '^FAIL' || true)"
  FAILED=$((FAILED + fails))
  if [ "$status" -ne 0 ] && { [ "$status" -ne "$verdict" ] || [ "$fails" -eq 0 ]; }; then
    fail "$what exited $status before finishing"
  fi
}

ROWS_STATUS=0
ROWS_OUTPUT="$(with_object_store "$PROJECT" "$BUCKET" bun_script "$REPO_ROOT/scripts/lib/verify-rows.ts" "$WORK/rows" "$READ" "$WORK/deleted-outputs")" || ROWS_STATUS=$?
count_step "checkpoint check" "$ROWS_OUTPUT" "$ROWS_STATUS"
PASSED="$(printf '%s\n' "$ROWS_OUTPUT" | grep -c '^PASS' || true)"

# The restored store must still refuse to replace an object: a scratch key is
# written once, then again with If-None-Match, which has to fail with 412.
if object_store "$PROJECT" "$BUCKET" create-only-check; then
  echo "PASS create-only write refused on $BUCKET (If-None-Match)"
else
  fail "create-only write was not refused on $BUCKET"
fi

# The restored API's own answer, in `locked` mode: the bucket check it runs
# at startup, then a restore plan for every pointer, each plan's versions
# read back and found held (scripts/lib/checkpoint-pins-cli.ts).
PLAN_STATUS=0
PLAN_OUTPUT="$(checkpoint_pins "$PROJECT" "$BUCKET" plans ${PLANS_ARGS[@]+"${PLANS_ARGS[@]}"} --read "$READ")" || PLAN_STATUS=$?
count_step "restore plan check" "$PLAN_OUTPUT" "$PLAN_STATUS" "$EXIT_VERIFY_FAILED"

[ -n "$IMAGE" ] || echo "SKIP restore plans against the worker image that will resume them — pass --image"
# Both need a running stack, not just the restored stores; the e2e runs them.
echo "SKIP resume continues the same native session — tests/e2e/restore-resume.sh"
echo "SKIP worker image digest matches manifest.json images.worker — tests/e2e/restore-resume.sh"
echo "checkpoints=$ROWS passed=$PASSED failed=$FAILED"
[ "$ROWS" -gt 0 ] || log "verify: warning — no checkpoint rows in project '$PROJECT'; nothing was compared"
[ "$FAILED" -eq 0 ] || exit "$EXIT_VERIFY_FAILED"
