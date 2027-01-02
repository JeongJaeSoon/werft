#!/usr/bin/env bash
# The test-ops installation's lifecycle in one place
#
#   scripts/test-ops.sh preflight [<manifest>]  check host and its workspace quota, checkout, env file, settings document, and on s3 the bucket
#                                              and S3 key (the deployed release when no manifest is named)
#   scripts/test-ops.sh deploy <manifest> [--no-conversation-runtime]
#                                              preflight, then start a release on an empty host, with
#                                              the conversation runtime unless turned off here
#                                              (the installation keeps the choice from then on)
#   scripts/test-ops.sh upgrade <manifest> [--approve-sessions <file>] [--approve-lost-files <file>]
#       [--conversation-runtime | --no-conversation-runtime]
#                                              preflight, then move to another release, with the
#                                              conversation runtime turned on or off (also when an
#                                              upgrade that stopped is run again). Refused, with
#                                              nothing stopped, when the release cannot migrate the
#                                              database from the one it is on, or its owner has a
#                                              blank or default password. A worker image
#                                              change is refused while a session has an uncollected
#                                              checkpoint the new image cannot restore (every session with
#                                              one when that cannot be checked), unless <file> lists
#                                              exactly the affected sessions. On localstack also
#                                              refused while the bucket lacks files the database names;
#                                              it says what was lost and writes the list, and
#                                              --approve-lost-files with that list goes on without them,
#                                              for good
#   scripts/test-ops.sh stop                    take the deployed release down; the volumes stay (never -v)
#   scripts/test-ops.sh start [--conversation-runtime | --no-conversation-runtime]
#                                              bring the deployed release back on the same volumes, after a
#                                              stop, a compose down, or a host restart that left it down; on a
#                                              running one, reapply a changed env file (CONSOLE_ORIGIN, ports),
#                                              or turn the conversation runtime on or off
#   scripts/test-ops.sh status                  containers, release, /readyz, scheduler and reconciler health, disk
#   scripts/test-ops.sh setup-link --email <address> --out <file>
#                                              write a one-time link that creates the first owner (that
#                                              address only) to <file>, new and 0600; only while no owner
#                                              exists; prints the file and the expiry; again replaces it
#   scripts/test-ops.sh backup [--stop [--before-rollback]]
#                                              stop admissions and writers, scripts/backup.sh, start
#                                              again those of them that ran
#                                              (--stop: leave them stopped, before a planned restart;
#                                              --before-rollback: leave nothing but the stores up, so
#                                              the release gone back to starts on addresses of its
#                                              own; first refuse, with nothing stopped, on
#                                              a LocalStack installation with moved model calls, which an
#                                              earlier release would make unreadable)
#   scripts/test-ops.sh restore-drill <backup-dir> [--bucket <new-empty-bucket>] [--port-base 25432] [--keep]
#       [--allow-missing-deletions]            restore into a new project (and on s3 the new bucket), verify,
#                                              tear the project down; the flag is restore.sh's
#   scripts/test-ops.sh reseed <backup-dir>     localstack: put a backup's objects back into an emptied
#                                              LocalStack (after a restart), then start
#   scripts/test-ops.sh repin-moved-calls [<backup-dir>]
#                                              localstack, with everything up: after a rollback, name in the
#                                              database the versions the moved files have now; with a backup,
#                                              first put back from it the files the bucket lacks; changes
#                                              nothing in the database when one is still missing or altered
#   scripts/test-ops.sh reset --yes             delete its containers, networks and volumes (the database included); an S3
#                                              bucket's objects, the env file and backups stay
#   scripts/test-ops.sh manifest <release-manifest.json> <settings-document>
#                                              print the deploy manifest of a GitHub Release's manifest
#   scripts/test-ops.sh init-config --console-origin <origin> [--api-port <port>] [--postgres-port <port>]
#       [--localstack-port <port>] [--installation-id <id>] [--settings-document <file>]
#       [--aws-region <region> --s3-bucket <bucket>]
#                                              write a new env file (0600) from infra/test-ops.env.example
#                                              with random secrets, printing none; never replaces one. On s3
#                                              the API's key comes from AWS_ACCESS_KEY_ID and
#                                              AWS_SECRET_ACCESS_KEY in the environment
#
# From the release bundle (werft-test-ops-<tag>.tar.gz, no checkout, no host
# bun) init-config, preflight, deploy, start, stop, status, setup-link, reset and manifest run; the
# helper runs in the release's own control-host image. upgrade, backup,
# reseed and restore-drill need the checkout at the release's source_commit;
# repin-moved-calls needs the checkout of the release rolled back from.
#
# The object store is $TEST_OPS_OBJECT_STORE at deploy: localstack (the
# default; in memory, lost on any restart) or s3 (AWS S3). Deploy records it
# and every later command uses that.
#
# Settings come from one env file outside the checkout, $TEST_OPS_ENV_FILE
# (/etc/werft/test-ops.env, mode 0600), which compose reads through
# --env-file; this script never sources it. State — the deployed manifest,
# upgrade approvals, backups, drill logs — goes to $TEST_OPS_STATE_DIR
# (/var/lib/werft/test-ops). The compose project is
# $TEST_OPS_PROJECT (werft-test-ops).
#
# Exit codes: 2 usage, 3 upgrade refused, 1 anything else.
#
# LocalStack keeps S3 in memory: a restart of its container, Docker or the
# host loses the checkpoint objects, and the API gives those checkpoints up at
# its next start (their sessions wait in recovery_required). To keep them over
# a planned restart: backup --stop before it, reseed after it. An upgrade that
# recreates the LocalStack container carries the bucket over by itself, and
# starts no writer on a bucket that lost what the database names.
set -euo pipefail

# A release bundle is a tree that carries BUNDLE and is not a git work tree of
# its own; a checkout never takes this path, whatever files it holds. The bundle
# must be what its SHA256SUMS lists and nothing else before any of it runs: the
# libraries sourced below and the helper image both come from the bundle.
# SHA256SUMS catches damage and stray files, not a forged bundle, so fetch it
# from the GitHub Release.
check_bundle_files() {
  local root="$1" listed actual
  [ -r "${root}/release-manifest.json" ] && [ -r "${root}/SHA256SUMS" ] \
    || { echo "error: the bundle is incomplete: release-manifest.json or SHA256SUMS is missing" >&2; exit 1; }
  (cd "$root" && if command -v sha256sum >/dev/null 2>&1; then sha256sum -c --quiet SHA256SUMS; else shasum -a 256 -c --quiet SHA256SUMS; fi) >&2 \
    || { echo "error: a bundle file differs from SHA256SUMS (above); download the bundle again" >&2; exit 1; }
  listed="$(awk '{print $2}' "${root}/SHA256SUMS" | sort)"
  actual="$(cd "$root" && find . ! -type d ! -path ./SHA256SUMS | sed 's|^\./||' | sort)"
  [ "$listed" = "$actual" ] \
    || { echo "error: the bundle holds files SHA256SUMS does not list, or lacks listed ones; download it again" >&2; exit 1; }
}
BUNDLE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE=checkout
if [ -e "${BUNDLE_ROOT}/BUNDLE" ] \
  && [ "$(git -C "$BUNDLE_ROOT" rev-parse --show-toplevel 2>/dev/null || true)" != "$(cd "$BUNDLE_ROOT" && pwd -P)" ]; then
  MODE=bundle
  check_bundle_files "$BUNDLE_ROOT"
fi

source "$(dirname "${BASH_SOURCE[0]}")/lib/backup-lib.sh"

ENV_FILE="${TEST_OPS_ENV_FILE:-/etc/werft/test-ops.env}"
STATE_DIR="${TEST_OPS_STATE_DIR:-/var/lib/werft/test-ops}"
PROJECT="${TEST_OPS_PROJECT:-werft-test-ops}"
# A failed first deploy leaves no current.json, so `stop` has nothing to read. Compose
# finds a project by its labels, but some versions refuse to run with no compose file
# and, given a model, remove only the networks a service of it uses: one placeholder
# service puts core's `default` and `postgres` networks in the model. Nothing is pulled
# or created.
DOWN_BY_NAME="echo '{\"services\":{\"x\":{\"image\":\"alpine:3\",\"networks\":[\"default\",\"postgres\"]}},\"networks\":{\"default\":{},\"postgres\":{}}}' | docker compose --project-name ${PROJECT} -f - down --remove-orphans"
CURRENT="${STATE_DIR}/current.json"
# The manifest of an upgrade that stopped the installation and did not finish.
PENDING="${STATE_DIR}/pending.json"
# project=…, installation=… and object_store=… of what deploy started;
# every later command must name the same.
IDENTITY="${STATE_DIR}/installation"
LOCK="${STATE_DIR}/lock"
# The worker image the last worker change replaced: the scheduler resumes on
# it the sessions whose checkpoints the release's image cannot restore.
PREVIOUS_WORKER="${STATE_DIR}/previous-worker"
# upgrade's copy of a LocalStack bucket while its container is recreated:
# checkpoint objects, so the owner alone reads it, like a backup (umask below).
CARRY="${STATE_DIR}/upgrade-objects"
# Each worker image's runtime combination, by digest.
RUNTIMES_DIR="${STATE_DIR}/worker-runtimes"
# The version a release gives each control-host and egress-proxy digest it
# names. Beside current.json and not in it: an earlier release's script, which a
# rollback runs, refuses a manifest with a field it does not know.
VERSIONS="${STATE_DIR}/release-versions.json"
# Kept while the installation was told --no-conversation-runtime.
CONVERSATION_RUNTIME_OFF="${STATE_DIR}/no-conversation-runtime"
HELPER="${REPO_ROOT}/scripts/lib/test-ops.ts"
RELEASE_MANIFEST="${REPO_ROOT}/release-manifest.json"
MIN_ENGINE_MAJOR=28
# 2.24.6: the restore drill's overlay over an include (compose.restore.yml).
MIN_COMPOSE=2.24.6
WAIT_TIMEOUT_SEC=600
EXIT_REFUSED=3

usage() {
  sed -n '2,84p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit "$EXIT_USAGE"
}

# --- arguments: all of them before anything touches the host ----------------
[ $# -ge 1 ] || usage
VERB="$1"
shift
MANIFEST=""
APPROVED=""
APPROVED_LOST=""
BACKUP_DIR=""
DRILL_BUCKET=""
PORT_BASE=25432
KEEP=0
ALLOW_MISSING_DELETIONS=""
STOP=0
BEFORE_ROLLBACK=0
SETUP_EMAIL=""
SETUP_OUT=""
CONVERSATION_RUNTIME=""
INIT_ORIGIN=""
INIT_API_PORT=""
INIT_POSTGRES_PORT=""
INIT_LOCALSTACK_PORT=""
INIT_INSTALLATION_ID=test-ops
INIT_SETTINGS_DOCUMENT=/etc/werft/settings.json
INIT_REGION=""
INIT_BUCKET=""
case "$VERB" in
  preflight)
    [ $# -le 1 ] || usage
    MANIFEST="${1:-}"
    ;;
  deploy)
    [ $# -ge 1 ] || usage
    MANIFEST="$1"
    case "${*:2}" in
      "") ;;
      --conversation-runtime) CONVERSATION_RUNTIME=1 ;;
      --no-conversation-runtime) CONVERSATION_RUNTIME=0 ;;
      *) usage ;;
    esac
    ;;
  upgrade)
    [ $# -ge 1 ] || usage
    MANIFEST="$1"
    shift
    while [ $# -gt 0 ]; do
      case "$1" in
        --approve-sessions) [ $# -ge 2 ] || usage; APPROVED="$2"; shift 2 ;;
        --approve-lost-files) [ -n "${2:-}" ] || usage; APPROVED_LOST="$2"; shift 2 ;;
        --conversation-runtime) CONVERSATION_RUNTIME=1; shift ;;
        --no-conversation-runtime) CONVERSATION_RUNTIME=0; shift ;;
        *) usage ;;
      esac
    done
    ;;
  status|stop)
    [ $# -eq 0 ] || usage
    ;;
  repin-moved-calls)
    [ $# -le 1 ] || usage
    BACKUP_DIR="${1:-}"
    ;;
  start)
    case "$*" in
      "") ;;
      --conversation-runtime) CONVERSATION_RUNTIME=1 ;;
      --no-conversation-runtime) CONVERSATION_RUNTIME=0 ;;
      *) usage ;;
    esac
    ;;
  setup-link)
    while [ $# -gt 0 ]; do
      case "$1" in
        --email) [ $# -ge 2 ] || usage; SETUP_EMAIL="$2"; shift 2 ;;
        --out) [ $# -ge 2 ] || usage; SETUP_OUT="$2"; shift 2 ;;
        *) usage ;;
      esac
    done
    [ -n "$SETUP_EMAIL" ] && [ -n "$SETUP_OUT" ] || usage
    [ ! -e "$SETUP_OUT" ] || die "setup-link: $SETUP_OUT exists; name a file that does not exist yet"
    # A file the bundle's SHA256SUMS does not list stops every later run.
    if [ "$MODE" = bundle ]; then
      out_dir="$(cd "$(dirname -- "$SETUP_OUT")" 2>/dev/null && pwd -P)" \
        || die "setup-link: the directory of $SETUP_OUT does not exist"
      case "$out_dir/" in
        "$(cd "$BUNDLE_ROOT" && pwd -P)/"*)
          die "setup-link: $SETUP_OUT is inside the release bundle; write it outside, for example under \$DEPLOYMENT_DIR" ;;
      esac
    fi
    ;;
  backup)
    case "$*" in
      "") ;;
      --stop) STOP=1 ;;
      "--stop --before-rollback") STOP=1; BEFORE_ROLLBACK=1 ;;
      *) usage ;;
    esac
    ;;
  reseed)
    [ $# -eq 1 ] || usage
    BACKUP_DIR="$1"
    ;;
  reset)
    [ "$*" = --yes ] || usage
    ;;
  restore-drill)
    while [ $# -gt 0 ]; do
      case "$1" in
        --bucket) [ $# -ge 2 ] || usage; DRILL_BUCKET="$2"; shift 2 ;;
        --port-base) [ $# -ge 2 ] || usage; PORT_BASE="$2"; shift 2 ;;
        --keep) KEEP=1; shift ;;
        --allow-missing-deletions) ALLOW_MISSING_DELETIONS="$1"; shift ;;
        -*) usage ;;
        *) [ -z "$BACKUP_DIR" ] || usage; BACKUP_DIR="$1"; shift ;;
      esac
    done
    [ -n "$BACKUP_DIR" ] || usage
    case "$PORT_BASE" in ''|*[!0-9]*) usage ;; esac
    ;;
  manifest)
    [ $# -eq 2 ] || usage
    MANIFEST="$1"
    SETTINGS_FILE="$2"
    ;;
  init-config)
    while [ $# -gt 0 ]; do
      [ $# -ge 2 ] || usage
      case "$1" in
        --console-origin) INIT_ORIGIN="$2" ;;
        --api-port) INIT_API_PORT="$2" ;;
        --postgres-port) INIT_POSTGRES_PORT="$2" ;;
        --localstack-port) INIT_LOCALSTACK_PORT="$2" ;;
        --installation-id) INIT_INSTALLATION_ID="$2" ;;
        --settings-document) INIT_SETTINGS_DOCUMENT="$2" ;;
        --aws-region) INIT_REGION="$2" ;;
        --s3-bucket) INIT_BUCKET="$2" ;;
        *) usage ;;
      esac
      shift 2
    done
    [ -n "$INIT_ORIGIN" ] || usage
    ;;
  *) usage ;;
esac
if [ "$MODE" = bundle ]; then
  case "$VERB" in
    upgrade|backup|reseed|repin-moved-calls|restore-drill)
      die "$VERB is not in the release bundle: its gate and restore tools need the checkout. git clone the repository, git checkout the release's source_commit, bun install --frozen-lockfile, and run scripts/test-ops.sh from there with the same env file and state directory (https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/single-server/)" ;;
  esac
fi
[ -z "$APPROVED" ] || [ -r "$APPROVED" ] || die "approval file $APPROVED not found"
[ -z "$APPROVED_LOST" ] || { [ -f "$APPROVED_LOST" ] && [ -r "$APPROVED_LOST" ]; } \
  || die "--approve-lost-files takes the list the upgrade wrote; $APPROVED_LOST is not a file that can be read"
case "$PROJECT" in
  ""|[!a-z0-9]*|*[!a-z0-9_-]*) die "TEST_OPS_PROJECT must match [a-z0-9][a-z0-9_-]*: '$PROJECT'" ;;
  werft) die "TEST_OPS_PROJECT werft is the local stack's project" ;;
esac
umask 077

# EXIT runs these last registered first: a reopen or a drill teardown before
# the lock goes. Each in a subshell, so one that dies skips none of the rest,
# but the command then fails: a backup whose reopen failed left the
# installation stopped.
CLEANUPS=()
on_exit() {
  local status=$? i failed=0
  for ((i = ${#CLEANUPS[@]} - 1; i >= 0; i--)); do (eval "${CLEANUPS[i]}") || failed=1; done
  if [ "$failed" = 1 ] && [ "$status" = 0 ]; then
    log "a cleanup step failed (above)"
    exit 1
  fi
}
trap on_exit EXIT

# One lifecycle command at a time per installation: a second backup or an
# upgrade would reopen the writers under a running backup. A lock left by a
# killed run names its pid; remove the directory once that run is gone.
take_lock() {
  mkdir "$LOCK" 2>/dev/null \
    || die "another test-ops command holds $LOCK ($(cat "$LOCK/pid" 2>/dev/null || echo "pid unknown")); if none runs, remove it"
  echo "$$" > "$LOCK/pid"
  CLEANUPS+=('rm -rf "$LOCK"')
}

# --- settings ------------------------------------------------------------------
check_env_file() {
  [ -f "$ENV_FILE" ] || die "env file $ENV_FILE not found (set TEST_OPS_ENV_FILE; https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/single-server/)"
  [ -r "$ENV_FILE" ] || die "env file $ENV_FILE is not readable by $(id -un)"
  [ -z "$(find "$ENV_FILE" -prune \( -perm -g=r -o -perm -g=w -o -perm -o=r -o -perm -o=w \))" ] \
    || die "env file $ENV_FILE is open to group or others; chmod 600 it"
  case "$(cd "$(dirname "$ENV_FILE")" && pwd -P)/" in
    "$(cd "$REPO_ROOT" && pwd -P)"/*) die "env file $ENV_FILE is inside the checkout; keep it outside" ;;
  esac
}

# Sets SOURCE_COMMIT, API_IMAGE, WORKER_IMAGE, EGRESS_PROXY_IMAGE and
# SETTINGS_DIGEST from a release manifest, refused unless every image is
# named by digest.
load_manifest() {
  local file="$1" out name value
  [ -r "$file" ] || die "manifest $file not found"
  out="$(run_helper manifest "$file")" || die "manifest $file refused (above)"
  while IFS='=' read -r name value; do
    case "$name" in
      SOURCE_COMMIT|API_IMAGE|WORKER_IMAGE|EGRESS_PROXY_IMAGE|SETTINGS_DIGEST) printf -v "$name" '%s' "$value" ;;
    esac
  done < <(printf '%s\n' "$out")
}

load_current() {
  [ -r "$CURRENT" ] || die "no release is deployed ($CURRENT); deploy one first"
  if [ -e "$PENDING" ] && [ "$VERB" != status ] && [ "$VERB" != reset ] \
    && ! { [ "$VERB" = upgrade ] && cmp -s "$MANIFEST" "$PENDING"; }; then
    die "an upgrade to $PENDING did not finish and the installation may be stopped; rerun upgrade with that manifest"
  fi
  load_manifest "$CURRENT"
}

# The rendered installation is the one deploy started: same project, same
# installation id, whose label is how its workers are found.
identity() {
  printf 'project=%s\ninstallation=%s\nobject_store=%s' "$PROJECT" "$(rendered scheduler EXECUTION_INSTALLATION_ID)" "$STORE"
}

check_identity() {
  [ -r "$IDENTITY" ] || die "$IDENTITY is missing; it is written by deploy"
  [ "$(identity)" = "$(cat "$IDENTITY")" ] \
    || die "$(identity | tr '\n' ' ') is not what was deployed ($(tr '\n' ' ' < "$IDENTITY")); TEST_OPS_PROJECT, EXECUTION_INSTALLATION_ID and the object store cannot change"
}

# The runtime combination a worker image prints, the value images.yml records
# beside its digest. Empty for an image too old to print one: the scheduler
# then launches every session on the release's image, as before.
worker_runtime() {
  local image="$1" cache
  cache="${RUNTIMES_DIR}/${image##*@}.json"
  if [ ! -s "$cache" ]; then
    mkdir -p "$RUNTIMES_DIR"
    if docker run --rm -i --network none --entrypoint bun "$image" run apps/worker/src/image-runtime.ts <<<'{}' 2>/dev/null \
      | jq -ce 'del(.profiles)' > "${cache}.new"; then
      mv "${cache}.new" "$cache"
    else
      rm -f "${cache}.new"
      return 0
    fi
  fi
  cat "$cache"
}

# Sets WORKER_IMAGE_RUNTIME and, when the image the last worker change
# replaced prints its own, WORKER_IMAGE_PREVIOUS and its runtime.
worker_images() {
  local previous=""
  WORKER_IMAGE_RUNTIME="$(worker_runtime "$WORKER_IMAGE")"
  WORKER_IMAGE_PREVIOUS=""
  WORKER_IMAGE_PREVIOUS_RUNTIME=""
  [ -n "$WORKER_IMAGE_RUNTIME" ] || return 0
  [ ! -r "$PREVIOUS_WORKER" ] || previous="$(cat "$PREVIOUS_WORKER")"
  [ -n "$previous" ] && [ "$previous" != "$WORKER_IMAGE" ] || return 0
  WORKER_IMAGE_PREVIOUS_RUNTIME="$(worker_runtime "$previous")"
  [ -z "$WORKER_IMAGE_PREVIOUS_RUNTIME" ] || WORKER_IMAGE_PREVIOUS="$previous"
}

# Where the loaded release's own manifest is, in RELEASE_SOURCE: a bundle
# carries it; a checkout fetches that of the v* tag at source_commit from the
# GitHub Release.
release_source() {
  if [ "$MODE" = bundle ]; then
    RELEASE_SOURCE=(--file "$RELEASE_MANIFEST")
  else
    RELEASE_SOURCE=(--tag "$(git -C "$REPO_ROOT" tag --points-at "$SOURCE_COMMIT" --list 'v*' --sort=-version:refname | sed -n 1p)") || RELEASE_SOURCE=(--tag "")
  fi
}

# Keeps the version the release gives its images, for image_version. What
# cannot be read adds nothing and stops nothing, and one line says so.
release_version() {
  local out known
  release_source
  if ! out="$(run_helper release-version "$SOURCE_COMMIT" "${RELEASE_SOURCE[@]}")"; then
    log "${VERB}: the release's version could not be read (above); the images say the commit they were built from"
    return 0
  fi
  known="$(jq -ce 'objects' "$VERSIONS" 2>/dev/null)" || known='{}'
  { jq -n --argjson known "$known" --argjson release "$out" '$known + $release' > "${VERSIONS}.new" && mv "${VERSIONS}.new" "$VERSIONS"; } \
    || log "${VERB}: the release's version could not be kept in $VERSIONS; the images say the commit they were built from"
}

# The version a release gave an image, by its digest; empty when none did, or
# the file is missing or damaged.
image_version() {
  jq -r --arg digest "${1##*@}" '.[$digest] | strings | select(test("^[A-Za-z0-9][A-Za-z0-9._-]*$"))' "$VERSIONS" 2>/dev/null || true
}

# Adds to the release's worker image's cached runtime the earlier builds the
# release names (restorableRuntimes of its manifest's workerRuntime), which
# the scheduler and the upgrade gate then resume on it. Whatever cannot be read
# or is not this release's adds nothing and stops nothing: the image resumes
# only its own build, as before, and one line says why.
release_runtime() {
  local runtime cache out
  runtime="$(worker_runtime "$WORKER_IMAGE")"
  [ -n "$runtime" ] || return 0
  cache="${RUNTIMES_DIR}/${WORKER_IMAGE##*@}.json"
  release_source
  if out="$(run_helper release-runtime "$cache" "$WORKER_IMAGE" "$SOURCE_COMMIT" "${RELEASE_SOURCE[@]}")"; then
    printf '%s\n' "${out%%$'\n'*}" > "${cache}.new" && mv "${cache}.new" "$cache"
    log "${VERB}: ${out#*$'\n'}"
  else
    jq -c 'del(.restorableRuntimes)' "$cache" > "${cache}.new" && mv "${cache}.new" "$cache"
    log "${VERB}: the release's earlier builds could not be read (above); the worker image resumes only checkpoints of its own build"
  fi
}

# verify-restore's --restorable-runtimes for an image whose cached runtime
# names earlier builds, in RESTORABLE_ARGS: the gate asks as the scheduler
# launches.
restorable_args() {
  local image="$1" file="$2"
  RESTORABLE_ARGS=()
  worker_runtime "$image" | jq -ce '.restorableRuntimes // empty' > "$file" || return 0
  RESTORABLE_ARGS=(--restorable-runtimes "$file")
}

conversation_runtime_wanted() {
  case "$CONVERSATION_RUNTIME" in 0) return 1 ;; 1) return 0 ;; esac
  [ ! -e "$CONVERSATION_RUNTIME_OFF" ]
}

# The runtime is the worker image on its other entry point, and runs on a
# Claude one alone. An image too old to print its engine is one.
claude_runtime() {
  [ -z "$1" ] || jq -e '(.engine // "claude") == "claude"' <<<"$1" >/dev/null
}

conversation_runtime_on() {
  conversation_runtime_wanted && claude_runtime "$(worker_runtime "$WORKER_IMAGE")"
}

# The choice this command was given, kept for the ones after it.
keep_conversation_runtime_choice() {
  case "$CONVERSATION_RUNTIME" in
    0) : > "$CONVERSATION_RUNTIME_OFF" ;;
    1) rm -f "$CONVERSATION_RUNTIME_OFF" ;;
  esac
}

# Says what the runtime takes of the daemon's memory; it refuses nothing, since
# what else the host runs is not known here.
runtime_memory() {
  local replicas total need
  conversation_runtime_on || return 0
  replicas="$(printf '%s' "$RENDER" | jq -r '.services["conversation-runtime"].deploy.replicas // 1')"
  [ "$replicas" != 0 ] \
    || die "CONVERSATION_RUNTIME_REPLICAS is 0; to run no conversation runtime, unset it and give deploy, upgrade or start --no-conversation-runtime"
  need=$((replicas * 2560))
  total="$(docker info --format '{{.MemTotal}}' 2>/dev/null)" || total=""
  if ! [[ "$total" =~ ^[1-9][0-9]*$ ]]; then
    log "preflight: the conversation runtime takes ${need} MiB; this daemon's memory could not be read"
    return 0
  fi
  total=$((total / 1048576))
  log "preflight: the conversation runtime takes ${need} MiB of this daemon's ${total} MiB"
  [ "$total" -ge "$need" ] \
    || log "preflight: WARNING: this daemon has less memory than the conversation runtime takes; --no-conversation-runtime on deploy, upgrade or start leaves it out"
}

# compose on the installation's settings: the env file through --env-file,
# the release's images, and nothing else from the caller's environment,
# which compose would otherwise prefer to the env file.
ops_compose() {
  local pass=(PATH="$PATH" HOME="$HOME") name overlay=() version
  for name in DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY; do
    [ -z "${!name:-}" ] || pass+=("${name}=${!name}")
  done
  worker_images
  ! { conversation_runtime_wanted && claude_runtime "$WORKER_IMAGE_RUNTIME"; } \
    || overlay=(-f "${REPO_ROOT}/infra/compose.conversation-runtime.yml")
  version="$(image_version "$API_IMAGE")"
  [ -z "$version" ] || { pass+=(CONTROL_HOST_VERSION="$version"); overlay+=(-f "${REPO_ROOT}/infra/compose.version.control-host.yml"); }
  version="$(image_version "$EGRESS_PROXY_IMAGE")"
  [ -z "$version" ] || { pass+=(EGRESS_PROXY_VERSION="$version"); overlay+=(-f "${REPO_ROOT}/infra/compose.version.egress-proxy.yml"); }
  env -i "${pass[@]}" API_IMAGE="$API_IMAGE" WORKER_IMAGE="$WORKER_IMAGE" EGRESS_PROXY_IMAGE="$EGRESS_PROXY_IMAGE" \
    WORKER_IMAGE_RUNTIME="$WORKER_IMAGE_RUNTIME" WORKER_IMAGE_PREVIOUS="$WORKER_IMAGE_PREVIOUS" \
    WORKER_IMAGE_PREVIOUS_RUNTIME="$WORKER_IMAGE_PREVIOUS_RUNTIME" \
    docker compose --project-name "$PROJECT" --env-file "$ENV_FILE" --profile apps \
    -f "${REPO_ROOT}/infra/compose.core.yml" -f "${REPO_ROOT}/infra/compose.test-ops.yml" \
    -f "${REPO_ROOT}/infra/compose.test-ops.${STORE}.yml" ${overlay[@]+"${overlay[@]}"} "$@"
}

# The installation as its containers get it. Held in memory only: it
# carries the secrets.
render() {
  local errors status=0
  errors="$(mktemp)"
  RENDER="$(ops_compose config --format json 2>"$errors")" || status=$?
  if [ "$status" != 0 ]; then
    run_helper render-refusal "$errors" >&2 || true
    rm -f "$errors"
    die "compose refused the installation's settings (above)"
  fi
  cat "$errors" >&2
  rm -f "$errors"
  API_URL="$(printf '%s' "$RENDER" | jq -r '.["x-test-ops-api-url"] // empty')"
}

check_render() {
  with_render check-render --store "$STORE" "$@" >/dev/null \
    || die "the settings are not a test-ops installation's (above)"
}

# One value a service gets, for the settings that are not secrets.
rendered() {
  printf '%s' "$RENDER" | jq -r --arg s "$1" --arg n "$2" '.services[$s].environment[$n] // empty'
}

# The released control-host image of the bundle's own release manifest. It
# holds the sources and dependencies scripts/lib/test-ops.ts imports, so the
# bundle needs no host bun. Only probe-store reaches the network (the bucket).
bundle_helper() {
  local network=none args=() mounts=() arg document image
  [ "${1:-}" != --net ] || { network=bridge; shift; }
  for arg in "$@"; do
    if [ -f "$arg" ]; then
      arg="$(cd "$(dirname "$arg")" && pwd -P)/$(basename "$arg")"
      mounts+=(-v "${arg}:${arg}:ro")
    fi
    args+=("$arg")
  done
  # check-render reads the settings document the render names.
  if [ -n "${RENDER:-}" ]; then
    document="$(printf '%s' "$RENDER" | jq -r '.services.migrate.volumes[]? | select(.target == "/settings/installation.json") | .source')"
    if [ -n "$document" ] && [ -f "$document" ]; then mounts+=(-v "${document}:${document}:ro"); fi
  fi
  image="$(jq -r '.images["control-host"] | "\(.image)@\(.digest)"' "$RELEASE_MANIFEST")"
  docker run --rm -i --network "$network" --user "$(id -u):$(id -g)" -e HOME=/tmp \
    --read-only --tmpfs /tmp -v "${HELPER}:/app/scripts/lib/test-ops.ts:ro" \
    ${mounts[@]+"${mounts[@]}"} --entrypoint bun "$image" run /app/scripts/lib/test-ops.ts "${args[@]}"
}

# `run_helper <command> [args]`: scripts/lib/test-ops.ts with no stdin.
run_helper() {
  if [ "$MODE" = bundle ]; then
    local out status=0
    out="$(mktemp)"
    bundle_helper "$@" </dev/null >"$out" 2> >(cat >&2) || status=$?
    cat "$out"
    rm -f "$out"
    return "$status"
  fi
  bun_script "$HELPER" "$@"
}

# `with_render <command> [args]`: scripts/lib/test-ops.ts with the render on
# stdin. stdout goes through a file, as bun_script explains.
with_render() {
  local out status=0
  out="$(mktemp)"
  if [ "$MODE" = bundle ]; then
    local net=""
    [ "$1" != probe-store ] || net=--net
    printf '%s' "$RENDER" | bundle_helper ${net:+"$net"} "$@" >"$out" 2> >(cat >&2) || status=$?
  else
    printf '%s' "$RENDER" | bun run "$HELPER" "$@" >"$out" 2> >(cat >&2) || status=$?
  fi
  cat "$out"
  rm -f "$out"
  return "$status"
}

# Runs a backup/restore script on the API's own S3 settings, AWS S3 itself:
# no endpoint, and no profile or session token of the caller's.
with_api_store() {
  local region key_id key
  region="$(rendered api AWS_REGION)"
  key_id="$(rendered api AWS_ACCESS_KEY_ID)"
  key="$(rendered api AWS_SECRET_ACCESS_KEY)"
  env -u AWS_ENDPOINT_URL -u AWS_SESSION_TOKEN -u AWS_PROFILE \
    AWS_REGION="$region" AWS_ACCESS_KEY_ID="$key_id" AWS_SECRET_ACCESS_KEY="$key" "$@"
}

# --- preflight -------------------------------------------------------------------
# Is version $1 (like 28.3.2, v2.39.1 or 2.24.6-desktop.1) at least $2 (x.y.z)?
version_at_least() {
  local IFS=. i have_part want_part
  # shellcheck disable=SC2206 # split on the dots
  local -a have=(${1#v}) want=($2)
  for i in 0 1 2; do
    have_part=${have[i]:-0}
    have_part=${have_part%%[!0-9]*}
    want_part=${want[i]:-0}
    [ "${have_part:-0}" -eq "$want_part" ] || { [ "${have_part:-0}" -gt "$want_part" ]; return; }
  done
}

# The loaded manifest names this release's commit and exactly its three images.
# A checkout has git for this.
check_bundle() {
  local image app name want
  [ "$(jq -r .commit "$RELEASE_MANIFEST")" = "$SOURCE_COMMIT" ] \
    || die "the manifest's source_commit is $SOURCE_COMMIT, this bundle is $(jq -r .commit "$RELEASE_MANIFEST")"
  for app in control-host:API_IMAGE worker:WORKER_IMAGE egress-proxy:EGRESS_PROXY_IMAGE; do
    want="$(jq -r --arg a "${app%%:*}" '.images[$a] | "\(.image)@\(.digest)"' "$RELEASE_MANIFEST")"
    name="${app#*:}"
    image="${!name}"
    [ "$image" = "$want" ] || die "the manifest's ${name} is $image, this bundle's release names $want"
  done
}

# The uid[:gid[,gid...]] a service reads its bind mounts as, empty when
# unknown: the render's `user:`, else what these images run as, plus the
# numeric `group_add` groups. postgres's entrypoint drops to its postgres user
# (also in ssl-cert, 101), LocalStack's supervisor stays root, and the
# control-host image runs as 1000.
mount_reader() {
  local user="$1" image="$2" reader="" uid gids="" group
  local -a added=()
  if [ -n "$user" ]; then
    case "$user" in *[!0-9:]* | :*) ;; *) reader="$user" ;; esac
  else
    case "$image" in
      postgres:*) reader='999:999,101' ;;
      localstack/localstack:*) reader='0:0' ;;
      "$API_IMAGE") reader='1000:1000' ;;
    esac
  fi
  [ -n "$reader" ] || return 0
  uid="${reader%%:*}"
  [ "$reader" = "$uid" ] || gids="${reader#*:}"
  [ -z "$3" ] || IFS=, read -r -a added <<<"$3"
  if [ "${#added[@]}" != 0 ]; then
    for group in "${added[@]}"; do
      case "$group" in '' | *[!0-9]*) ;; *) gids="${gids:+$gids,}$group" ;; esac
    done
  fi
  printf '%s:%s' "$uid" "$gids"
}

# Sets MODE_OK to the find expression for "uid $2 (groups $3, comma
# separated) has the permission bits $1 (4 read, 5 read and search)", by
# owner, then group, then others.
mode_ok() {
  local bits="$1" uid="$2" group in_group=() not_group=()
  local -a groups=()
  [ -z "$3" ] || IFS=, read -r -a groups <<<"$3"
  if [ -z "$uid" ]; then
    MODE_OK=(-perm "-00${bits}")
    return 0
  fi
  MODE_OK=(\( -user "$uid" -perm "-${bits}00" \))
  if [ "${#groups[@]}" = 0 ]; then
    MODE_OK+=(-o \( ! -user "$uid" -perm "-00${bits}" \))
    return 0
  fi
  for group in "${groups[@]}"; do
    in_group+=(-o -group "$group")
    not_group+=(! -group "$group")
  done
  MODE_OK+=(-o \( ! -user "$uid" \( "${in_group[@]:1}" \) -perm "-0${bits}0" \)
    -o \( ! -user "$uid" "${not_group[@]}" -perm "-00${bits}" \))
}

# Compose bind-mounts host files (the release's init SQL, the settings
# document) into containers that do not run as
# the operator, so a checkout or bundle made under umask 077 or 027 otherwise
# surfaces only as an unhealthy postgres or a failed migrate after deploy has
# created the database volume.
check_mount_modes() {
  local list found errs service user image added source reader uid gid path file_ok dir_ok closed_at=() closed=()
  list="$(mktemp)" found="$(mktemp)" errs="$(mktemp)"
  if ! printf '%s' "$RENDER" | jq -j '.services | to_entries[] | .key as $s | .value as $v
      | ($v.volumes // [])[] | select(.type == "bind")
      | "\($s)\u0000\($v.user // "")\u0000\($v.image // "")\u0000\(($v.group_add // []) | map(tostring) | join(","))\u0000\(.source)\u0000"' >"$list"; then
    rm -f "$list" "$found" "$errs"
    die "cannot read the bind mounts of the render"
  fi
  while IFS= read -r -d '' service && IFS= read -r -d '' user && IFS= read -r -d '' image \
    && IFS= read -r -d '' added && IFS= read -r -d '' source; do
    # A missing source is compose's to create, as an empty directory.
    [ -e "$source" ] || continue
    reader="$(mount_reader "$user" "$image" "$added")"
    uid="${reader%%:*}" gid=""
    [ "$reader" = "$uid" ] || gid="${reader#*:}"
    [ "$uid" != 0 ] || continue
    mode_ok 4 "$uid" "$gid"
    file_ok=("${MODE_OK[@]}")
    mode_ok 5 "$uid" "$gid"
    dir_ok=("${MODE_OK[@]}")
    closed_at=(\( \( -type f ! \( "${file_ok[@]}" \) \) -o \( -type d ! \( "${dir_ok[@]}" \) \) \) -print0)
    if ! find -H "$source" "${closed_at[@]}" >"$found" 2>"$errs"; then
      cat "$errs" >&2
      rm -f "$list" "$found" "$errs"
      die "cannot check the modes under $source (above)"
    fi
    while IFS= read -r -d '' path; do closed+=("$path ($service, uid ${uid:-unknown})"); done <"$found"
  done <"$list"
  rm -f "$list" "$found" "$errs"
  [ "${#closed[@]}" != 0 ] || return 0
  printf '  %s\n' "${closed[@]:0:10}" >&2
  [ "${#closed[@]}" -le 10 ] || printf '  ... and %s more\n' "$((${#closed[@]} - 10))" >&2
  die "${#closed[@]} path(s) the containers mount cannot be read by the user their container runs as (above). Give that user read access (chmod -R o+rX on the checkout or bundle directory and chmod o+r on the settings document are enough), or make them again under umask 022"
}

# The prepare-storage page's quota probe: the local driver refuses a size option
# unless the data-root is XFS mounted with prjquota. Only the daemon's answer
# counts, so a DOCKER_HOST daemon is checked too. The scheduler still runs its
# full probe at startup (deploy and upgrade wait for it). Not on start or
# upgrade: an installed host whose disk filled up fails this probe too, and
# the scheduler it would keep down is what reclaims finished workspaces.
check_workspace_quota() {
  local probe
  probe="${PROJECT}-quota-probe-$(date -u +%Y%m%dt%H%M%Sz)-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
  docker volume create --driver local --opt size=64m "$probe" >/dev/null \
    || die "the workspace quota probe failed (above): Docker's data-root must be on XFS mounted with prjquota; prepare the disk first (https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/prepare-storage/)"
  docker volume rm "$probe" >/dev/null || log "could not remove the quota probe volume $probe; remove it with docker volume rm $probe"
}

# The loaded manifest against this host.
preflight() {
  local head engine compose_version running_port="" quota=""
  if [ "$MODE" = bundle ]; then
    require_tools docker jq curl
    check_bundle
  else
    require_tools docker jq bun git curl
    head="$(git -C "$REPO_ROOT" rev-parse HEAD)"
  fi
  if [ "$MODE" = bundle ]; then
    :
  elif [ "$VERB" = start ]; then
    # Start recreates containers from the compose files, and those live in
    # infra/: another commit is fine while they are the release's own.
    [ "$head" = "$SOURCE_COMMIT" ] || git -C "$REPO_ROOT" diff --quiet "$SOURCE_COMMIT" "$head" -- infra 2>/dev/null \
      || die "the checkout is at $head and its infra/ differs from the manifest's source_commit $SOURCE_COMMIT (or that commit is not in this checkout); check that commit out first"
  else
    [ "$head" = "$SOURCE_COMMIT" ] \
      || die "the checkout is at $head, the manifest's source_commit is $SOURCE_COMMIT; check that commit out first"
  fi
  [ "$MODE" = bundle ] || [ -z "$(git -C "$REPO_ROOT" status --porcelain --untracked-files=no)" ] \
    || die "the checkout has local changes; the compose files must be the release's"
  engine="$(docker version --format '{{.Server.Version}}' 2>/dev/null)" || die "cannot reach the Docker daemon"
  version_at_least "$engine" "${MIN_ENGINE_MAJOR}.0.0" \
    || die "Docker Engine $engine is too old; worker networks need $MIN_ENGINE_MAJOR or newer (gateway_mode_ipv4=isolated)"
  compose_version="$(docker compose version --short 2>/dev/null)" || die "docker compose (v2) is not installed"
  version_at_least "$compose_version" "$MIN_COMPOSE" || die "docker compose $compose_version is too old; $MIN_COMPOSE or newer"
  render
  # Off is the LocalStack test mode: no kernel quota to probe, and the
  # workers measure their workspaces instead. check-render refuses it on s3.
  case "$VERB" in
    preflight | deploy)
      if [ "$(rendered scheduler EXECUTION_WORKSPACE_QUOTA)" = off ]; then
        quota=", no workspace quota (test mode, not for production)"
      else
        check_workspace_quota && quota=", workspace quota"
      fi
      ;;
  esac
  check_mount_modes
  # Before the bucket is touched with what may be another installation's settings.
  [ ! -e "$IDENTITY" ] || check_identity
  # Reseed alone moves a running LocalStack: it puts the objects back.
  if [ "$STORE" = localstack ]; then
    running_port="$(ops_compose ps -q localstack)" || die "cannot tell whether LocalStack runs"
    [ -z "$running_port" ] || running_port="$(ops_compose port localstack 4566)" \
      || die "cannot read the port of the running LocalStack"
  fi
  check_render ${SETTINGS_DIGEST:+--settings-digest "$SETTINGS_DIGEST"} ${running_port:+--localstack-port "${running_port##*:}"}
  runtime_memory
  if [ "$STORE" = s3 ]; then
    with_render probe-store || die "the bucket or the API's S3 key failed (above)"
  else
    # LocalStack starts with the installation; the API checks its bucket at
    # startup, and deploy and upgrade wait for that.
    log "preflight: object store is LocalStack on port $(printf '%s' "$RENDER" | jq -r '.services.localstack.ports[0].published'), in memory — a restart loses every checkpoint object (https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/try-locally/)"
  fi
  log "preflight: passed — Docker Engine $engine, compose $compose_version${quota}, store $STORE, source $SOURCE_COMMIT, settings $SETTINGS_DIGEST, api $API_URL, postgres port $(printf '%s' "$RENDER" | jq -r '.services.postgres.ports[0].published')"
}

# --- lifecycle -------------------------------------------------------------------
readyz() { curl -sS --max-time 3 "$API_URL/readyz" 2>/dev/null || true; }

# Starts what is not running and waits for every healthcheck, the
# scheduler's included: its first pass runs the network isolation and
# workspace quota probes. Every long-running app service is named: compose
# starts only the named ones and what they depend on, so a service left out
# would never run and never get a changed env file.
start_apps() {
  ops_compose up -d --wait --wait-timeout "$WAIT_TIMEOUT_SEC" "$@" api scheduler reconciler slack maintenance \
    || start_failed migrate egress-proxy scheduler api slack
  if conversation_runtime_on; then
    start_runtimes "$@"
  else
    ! conversation_runtime_wanted \
      || log "conversation runtime: left out, the release's worker image is not a Claude one"
    remove_runtimes
  fi
  log "readyz: $(readyz)"
}

# Where every container of the installation but its stores is down, as
# stop_all_but_stores leaves it: a stopped one holds no address. Postgres comes
# up alone for it. Any doubt leaves the addresses as they are.
forget_stopped_addresses() {
  local installation up=(--filter status=running --filter status=restarting --filter status=paused) found service
  installation="$(rendered scheduler EXECUTION_INSTALLATION_ID)"
  found="$(docker ps -a "${up[@]}" --filter "label=com.docker.compose.project=${PROJECT}" \
    --format '{{.Label "com.docker.compose.service"}}' \
    && docker ps -a "${up[@]}" --filter "label=werft.installation=${installation}" --format worker)" || return 0
  while IFS= read -r service; do
    case "$service" in postgres | localstack | "") ;; *) return 0 ;; esac
  done <<<"$found"
  ops_compose up -d --wait --wait-timeout "$WAIT_TIMEOUT_SEC" postgres || return 0
  forget_addresses ops_compose exec -T postgres psql -v ON_ERROR_STOP=1 -X -q \
    -U "$(rendered postgres POSTGRES_USER)" -d "$(rendered postgres POSTGRES_DB)"
}

start_failed() {
  log "the installation did not become healthy; last log lines of the services that fail first:"
  ops_compose logs --no-color --tail 30 "$@" >&2 || true
  # A first deploy that fails leaves no current.json, so `stop` has nothing to take down.
  die "start failed (log lines above; for the scheduler, its quota or network preflight is the usual cause, https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/single-server/). Containers that started stay up; take them down with: ${DOWN_BY_NAME} (never -v; the volumes stay)"
}

# After the api, and one at a time where the definition changed: the old
# container lets its turns end and is gone before its successor starts, so
# with two or more one keeps answering. `up` alone would replace them together.
start_runtimes() {
  local want have id
  if [ "${1:-}" != --no-recreate ]; then
    want="$(ops_compose config --hash conversation-runtime)" \
      || die "cannot read the conversation runtime's definition of this release"
    for id in $(ops_compose ps -aq conversation-runtime); do
      # Gone already where fewer are asked for now: an earlier `up` removed it.
      have="$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.config-hash" }}' "$id" 2>/dev/null)" \
        || continue
      [ "$want" != "conversation-runtime $have" ] || continue
      log "replacing conversation runtime container $id"
      docker stop "$id" >/dev/null && docker rm -v "$id" >/dev/null \
        || die "could not remove conversation runtime container $id; run the same command again"
      runtimes_up "$@"
    done
  fi
  runtimes_up "$@"
}

# Those an installation that now runs none still has. Found by their labels:
# compose knows no such service once its overlay is left out.
remove_runtimes() {
  local ids id
  ids="$(docker ps -aq --filter "label=com.docker.compose.project=${PROJECT}" \
    --filter "label=com.docker.compose.service=conversation-runtime")" \
    || die "docker ps failed; cannot tell whether a conversation runtime is left"
  [ -z "$ids" ] && return 0
  log "removing the conversation runtime"
  for id in $ids; do
    docker stop "$id" >/dev/null && docker rm -v "$id" >/dev/null \
      || die "could not remove conversation runtime container $id; run the same command again"
  done
}

# Starts as many as CONVERSATION_RUNTIME_REPLICAS asks for, replacing none.
# Given the flags of start_apps: its --no-deps has to hold here too, since the
# runtime reaches migrate through the api it depends on.
runtimes_up() {
  [ "${1:-}" != --no-recreate ] || shift
  ops_compose up -d --wait --wait-timeout "$WAIT_TIMEOUT_SEC" --no-recreate "$@" conversation-runtime \
    || start_failed conversation-runtime
}

# Admissions stop with the api and slack, which starts sessions from Slack
# messages; the scheduler, the reconciler and maintenance (checkpoint GC
# deletes objects) follow, then the workers the scheduler launched, which
# outlive it. backup.sh checks for itself that none of those that write
# checkpoints or their objects is left.
stop_writers() {
  local installation workers
  installation="$(rendered scheduler EXECUTION_INSTALLATION_ID)"
  [ -n "$installation" ] || die "no EXECUTION_INSTALLATION_ID; cannot tell this installation's workers apart"
  log "stopping admissions and writers: api, slack, scheduler, reconciler, maintenance"
  ops_compose stop api slack scheduler reconciler maintenance
  workers="$(docker ps -q --filter "label=werft.installation=${installation}")" \
    || die "docker ps failed; cannot tell whether workers of installation $installation run"
  if [ -n "$workers" ]; then
    log "stopping $(printf '%s\n' "$workers" | grep -c .) worker container(s) of installation $installation"
    printf '%s\n' "$workers" | xargs docker stop >/dev/null
  fi
}

# Before LocalStack is made anew: it can be given the address of any container
# that goes down around it, so all of them are down first, and
# forget_stopped_addresses then runs before the next one starts. The
# conversation runtime first, while the api still answers the turns it lets
# end, and the egress proxy last, which carries the workers' calls.
stop_all_but_stores() {
  local runtimes
  runtimes="$(docker ps -q --filter "label=com.docker.compose.project=${PROJECT}" \
    --filter "label=com.docker.compose.service=conversation-runtime")" \
    || die "docker ps failed; cannot tell whether a conversation runtime runs"
  if [ -n "$runtimes" ]; then
    log "stopping the conversation runtime"
    printf '%s\n' "$runtimes" | xargs docker stop >/dev/null
  fi
  stop_writers
  ops_compose stop egress-proxy
}

# stop_writers stops every worker carrying the installation id, so a new
# installation must not share one with anything already on the daemon.
in_use_by_others() {
  local installation found
  installation="$(rendered scheduler EXECUTION_INSTALLATION_ID)"
  found="$(docker ps -aq --filter "label=werft.installation=${installation}" \
    && docker ps -aq --filter "label=werft.egress-proxy=${installation}")" \
    || die "docker ps failed; cannot tell whether installation id $installation is in use"
  [ -z "$found" ] \
    || die "containers on this daemon already carry installation id $installation; pick another EXECUTION_INSTALLATION_ID"
}

# What stop_writers stopped, started again as it was: nothing is recreated.
# Without the apps' dependencies compose would run the old migrate container
# again too, with the database password it was made with.
reopen() {
  local under=(postgres egress-proxy)
  [ "$STORE" != localstack ] || under+=(localstack)
  log "reopening"
  ops_compose up -d --wait --wait-timeout "$WAIT_TIMEOUT_SEC" --no-recreate "${under[@]}" \
    || start_failed "${under[@]}"
  start_apps --no-recreate --no-deps
}

# After a backup: only those of the stopped apps that ran before it, so it
# turns nothing on or off. --no-deps keeps compose from starting anything else.
reopen_running() {
  [ "$#" -gt 0 ] || return 0
  log "reopening: $*"
  ops_compose up -d --wait --wait-timeout "$WAIT_TIMEOUT_SEC" --no-recreate --no-deps "$@" \
    || start_failed "$@"
  log "readyz: $(readyz)"
}

# Back to the release current.json names, after an upgrade stopped short:
# its images, not the target's, so a service the installation has no
# container for yet is not made from the release that was refused.
reopen_current() {
  load_manifest "$CURRENT"
  # What the refused upgrade was told about the runtime is not kept.
  CONVERSATION_RUNTIME=""
  reopen
  rm -f "$PENDING"
}

record_release() {
  local file="$1" verb="$2"
  cp "$file" "${CURRENT}.new" && mv "${CURRENT}.new" "$CURRENT"
  printf '%s %s by %s: source %s worker %s settings %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$verb" "$(id -un)" \
    "$SOURCE_COMMIT" "$WORKER_IMAGE" "$SETTINGS_DIGEST" >> "${STATE_DIR}/history.log"
}

# Deploy's: the seed took the document into the empty installation, as its
# migrate container says (the seed takes all of it or nothing). An upgrade does
# not ask, since the console may change what the document says.
settings_applied() {
  local said
  said="$(mktemp)"
  { ops_compose logs --no-color --no-log-prefix migrate </dev/null >"$said" 2>&1 \
    && grep -qF "seeded from the settings document /settings/installation.json " "$said"; } \
    || { tail -n 30 "$said" >&2; rm -f "${said:?}"; die "the database does not hold the settings document the manifest names"; }
  rm -f "${said:?}"
}

database_answer() {
  ops_compose exec -T postgres psql -v ON_ERROR_STOP=1 -X -q -At \
    -U "$(rendered postgres POSTGRES_USER)" -d "$(rendered postgres POSTGRES_DB)" \
    -c "$1" </dev/null
}

# Sessions with a checkpoint no collection has ended, one id per line.
uncollected_sessions() {
  database_answer "SELECT DISTINCT session_id FROM checkpoints WHERE collected_at IS NULL ORDER BY 1"
}

# verify-restore of the bucket against <image>, its lines into <output>.
# $READ_OBJECTS keeps what one upgrade's runs have read, so the runs after the
# writers stopped read only what changed since the ones before.
upgrade_verify() {
  local image="$1" bucket="$2" output="$3" restorable status=0
  restorable="$(mktemp)"
  restorable_args "$image" "$restorable"
  set -- "${REPO_ROOT}/scripts/verify-restore.sh" --project "$PROJECT" --bucket "$bucket" \
    --image "$image" ${RESTORABLE_ARGS[@]+"${RESTORABLE_ARGS[@]}"} --read "$READ_OBJECTS"
  if [ "$STORE" = s3 ]; then
    (with_api_store "$@" --object-store env) > "$output" || status=$?
  else
    "$@" --object-store localstack > "$output" || status=$?
  fi
  rm -f "$restorable"
  return "$status"
}

# Sessions whose current checkpoint the target worker image cannot restore, into
# <affected>, and what verify-restore said of that image into <output>.
# verify-restore's complete summary distinguishes an expected incompatible
# verdict from a broken/incomplete check; the helper falls back to every
# uncollected session for the latter.
upgrade_affected_sessions() {
  local previous_worker="$1" output="$2" affected="$3" all bucket status=0
  all="$(mktemp)"
  if ! uncollected_sessions > "$all"; then
    rm -f "$all"
    return 1
  fi
  if [ "$WORKER_IMAGE" = "$previous_worker" ]; then
    cp "$all" "$affected"
    rm -f "$all"
    return 0
  fi
  bucket="$(rendered api S3_BUCKET)"
  if [ -n "$bucket" ]; then
    upgrade_verify "$WORKER_IMAGE" "$bucket" "$output" || status=$?
  else
    status=1
  fi
  if ! bun_script "$HELPER" upgrade-impact "$status" "$output" "$all" > "$affected"; then
    cp "$all" "$affected"
    log "upgrade: could not classify restore plans; fail-closed to every uncollected session"
  fi
  # The upgrade keeps the replaced image as the previous one, which the
  # scheduler uses only when both images print their runtime.
  if [ -n "$bucket" ] \
    && [ -n "$(worker_runtime "$WORKER_IMAGE")" ] && [ -n "$(worker_runtime "$previous_worker")" ]; then
    upgrade_previous_filter "$previous_worker" "$affected" "$all" "$bucket" "$status" "$output"
  fi
  rm -f "$all"
}

# Narrows $affected to the sessions the previous image cannot restore either.
# The helper keeps the list whole when either check failed closed, and a
# helper that cannot run leaves it as it was.
upgrade_previous_filter() {
  local previous_worker="$1" affected="$2" all="$3" bucket="$4" \
    target_status="$5" target_output="$6" output status=0
  output="$(mktemp)"
  upgrade_verify "$previous_worker" "$bucket" "$output" || status=$?
  if bun_script "$HELPER" upgrade-previous "$all" "$target_status" "$target_output" "$status" "$output" \
    > "${affected}.new"; then
    log "upgrade: $(grep -c . "$affected" || true) session(s) incompatible with the target, $(grep -c . "${affected}.new" || true) of them with the previous image $previous_worker too"
    mv "${affected}.new" "$affected"
  else
    rm -f "${affected}.new"
    log "upgrade: could not check the previous image; every session incompatible with the target stays affected"
  fi
  rm -f "$output"
}

deploy() {
  take_lock
  [ ! -e "$CURRENT" ] || die "a release is already deployed ($CURRENT); use upgrade"
  ! project_has_resources "$PROJECT" \
    || die "project '$PROJECT' already has containers, volumes or networks while $CURRENT names no release; its data is not touched. If this installation was deployed under other names, set TEST_OPS_PROJECT, TEST_OPS_STATE_DIR and TEST_OPS_ENV_FILE to them"
  load_manifest "$MANIFEST"
  preflight
  in_use_by_others
  identity > "$IDENTITY"
  release_version
  release_runtime
  # Before the apps: a start that fails leaves containers, and the next command
  # has to read the choice they were started under.
  keep_conversation_runtime_choice
  start_apps
  settings_applied
  record_release "$MANIFEST" deploy
  log "deploy: done — the link that creates the first owner: scripts/test-ops.sh setup-link --email <address> --out <file>"
  log "deploy: then sign in to the web console and make a personal API key there"
}

# --- LocalStack's bucket over an upgrade --------------------------------------
# LocalStack keeps S3 in memory and compose recreates its container when the
# service's definition changed. The definition holds the absolute path of the
# init script it mounts, so the release's own files read from another
# directory (a bundle's, another checkout's) are a change too. upgrade copies
# the bucket out before such a recreate and puts it back before any writer
# starts; where there is nothing to put back it stops instead.

# How many files the archive job moved out of the database, without those given
# up as lost. A release from before a table has none of its kind.
moved_files() {
  local table total=0 found
  for table in session_event_archives model_call_archives; do
    found="$(database_answer "SELECT to_regclass('$table') IS NOT NULL")" || return 1
    [ "$found" = t ] || continue
    found="$(database_answer "SELECT count(*) FROM $table WHERE version_id <> 'lost'")" || return 1
    total=$((total + found))
  done
  echo "$total"
}

# Whether the database names an object: a checkpoint's, or a moved file.
names_objects() {
  local sessions moved
  sessions="$(uncollected_sessions)" || die "could not list the sessions with uncollected checkpoints"
  [ -z "$sessions" ] || return 0
  moved="$(moved_files)" || die "could not count the files of moved session records and model calls"
  [ "$moved" != 0 ]
}

# Whether `up` leaves the running LocalStack container as it is.
localstack_stays() {
  local id want have
  id="$(ops_compose ps -q localstack)" || die "cannot tell whether LocalStack runs"
  [ -n "$id" ] || return 1
  want="$(ops_compose config --hash localstack)" || die "cannot read the LocalStack definition of this release"
  have="$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.config-hash" }}' "$id")" \
    || die "cannot read the definition the running LocalStack was made from"
  [ "$want" = "localstack $have" ]
}

# The database names objects and the bucket holds no object version. The API
# gives the checkpoints up at its next start; nothing gives a moved file up.
# No LocalStack container counts too, since a new one starts empty.
bucket_lost() {
  local bucket="$1" usage
  names_objects || return 1
  [ -n "$(ops_compose ps -q localstack)" ] || return 0
  usage="$(object_store "$PROJECT" "$bucket" versions)" || die "could not read bucket $bucket in LocalStack"
  [ "${usage%% *}" = 0 ]
}

LOST_FILES_GUIDE="https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#lost-moved-files"

# What the database names and LocalStack does not hold, into <list>: a line for
# each moved file, and on an emptied bucket one for each session's checkpoints.
# A checkpoint lost from a bucket that still holds others is the gate's.
list_lost() {
  local bucket="$1" list="$2"
  checkpoint_pins "$PROJECT" "$bucket" lost-files > "$list" || die "could not check the moved files in bucket $bucket"
  ! bucket_lost "$bucket" || uncollected_sessions | sed 's/^/checkpoints-of /' >> "$list"
}

# The ways back from a backup once the whole bucket is gone. The checkpoints
# have to be given up before the moved files are put back: the API does so at
# its start only while the bucket is empty.
ways_back() {
  cat <<'WAYS'
From the backup --stop taken right before LocalStack restarted, everything comes back. In the checkout at the deployed release's source_commit:
  scripts/test-ops.sh reseed <backup-dir>
From any other backup taken after the files were moved, the moved session records and model calls come back, and the checkpoints are given up (their sessions wait in recovery_required). reseed refuses such a backup and leaves the installation stopped, so do not use it here. In the checkout at the deployed release's source_commit:
  scripts/test-ops.sh stop
  scripts/test-ops.sh start
and then in the checkout of the release to upgrade to:
  scripts/test-ops.sh repin-moved-calls <backup-dir>
WAYS
}

# Says what was lost and how to go on, a backup first.
lost_refusal() {
  local bucket="$1" list="$2" what back
  what="$(awk '
    $1 == "checkpoints-of" { sessions++; next }
    { files++; count[$4] += $3; if (!($2 in seen)) { seen[$2]; days[++n] = $2 } }
    END {
      if (files) {
        printf "%d moved file(s) with %d event(s) of session records and %d model call(s), of these days (UTC):", files, count["events"], count["calls"]
        for (i = 1; i <= n; i++) printf " %s", days[i]
      }
      if (sessions) printf "%scheckpoints of %d session(s)", (files ? "; and " : ""), sessions
    }' <(sort -k2,2 "$list"))"
  if bucket_lost "$bucket"; then
    back="$(ways_back)"
  else
    back="From any backup taken after the files were moved, in the checkout of the release to upgrade to:
  scripts/test-ops.sh repin-moved-calls <backup-dir>"
  fi
  die "upgrade: LocalStack's bucket $bucket lost what the database names: $what. No writer was started. The list is in $list.
Put the files back from a backup first, then run this upgrade again.
$back
Only when no backup holds them can they not be brought back. To go on without them for good, run this upgrade again with --approve-lost-files $list: the screens then say that these files were lost, sessions whose checkpoints were lost wait in recovery_required, and the rest opens as before ($LOST_FILES_GUIDE)"
}

# Before anything stops: what LocalStack lost is put to the operator, and with
# their approval given up, so that nothing after this looks for it. Fewer lost
# than approved is a run after one that stopped short.
settle_lost_files() {
  local bucket="$1" list moved status=0
  names_objects || return 0
  [ -n "$(ops_compose ps -q localstack)" ] \
    || die "upgrade: LocalStack does not run, so its bucket $bucket is gone while the database names checkpoints or moved files in it; no writer was started.
Put the files back from a backup first, then run this upgrade again.
$(ways_back)
With no backup, run stop and start of these alone, then this upgrade again: it lists the moved files that were lost and how to go on without them ($LOST_FILES_GUIDE)"
  list="${STATE_DIR}/upgrade-$(date -u +%Y%m%dT%H%M%SZ).lost"
  moved="$(moved_files)" || die "could not count the files of moved session records and model calls"
  [ "$moved" = 0 ] || log "upgrade: reading the $moved moved file(s) in LocalStack, before anything stops"
  list_lost "$bucket" "$list"
  if [ ! -s "$list" ]; then
    rm -f "$list"
    return 0
  fi
  [ -n "$APPROVED_LOST" ] || lost_refusal "$bucket" "$list"
  # Only 1 says that every line is named: 0 found one that is not, and more
  # than 1 compared nothing.
  grep -vxFf "$APPROVED_LOST" "$list" >/dev/null || status=$?
  case "$status" in
    1) ;;
    0) log "upgrade: $APPROVED_LOST does not name all that is lost now"
       lost_refusal "$bucket" "$list" ;;
    *) die "upgrade: $APPROVED_LOST could not be compared with what is lost now ($list); nothing was given up" ;;
  esac
  jq -n --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg operator "$(id -un)" \
    --arg file "$APPROVED_LOST" --rawfile lost "$list" \
    '{at: $at, operator: $operator, approval_file: $file, lost: ($lost | rtrimstr("\n") | split("\n"))}' \
    > "${STATE_DIR}/approvals/$(date -u +%Y%m%dT%H%M%SZ)-lost-files.json"
  checkpoint_pins "$PROJECT" "$bucket" give-up-lost-files "$APPROVED_LOST" \
    || die "upgrade: the lost files could not be given up (above); nothing was stopped, run the same upgrade again"
  if grep -q '^checkpoints-of ' "$list"; then
    # The deployed API gives them up at a start on an emptied bucket, by the
    # rules of the schema the database still has.
    ops_compose restart --no-deps api
    reopen_running api
    [ -z "$(uncollected_sessions)" ] \
      || die "upgrade: the API did not give up the checkpoints the bucket lost (docker compose logs api); nothing was upgraded, run the same upgrade again"
  fi
  log "upgrade: gave up $(grep -c . "$list") lost file(s) and checkpoint(s), as approved; recorded in ${STATE_DIR}/approvals"
}

# `refuse_localstack_recreate <command> [<how to go on all the same>]`: start and
# reseed carry no object over, so neither recreates a LocalStack that runs.
refuse_localstack_recreate() {
  local command="$1" anyway="${2:-}" from lost region
  lost="LocalStack keeps objects in memory only, so recreating it would lose what every session saved and every moved session record and model call; nothing was changed"
  ! localstack_stays || return 0
  from="$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' \
    "$(ops_compose ps -q localstack)")" || die "cannot tell which folder the running LocalStack was started from"
  from="${from%/infra}"
  [ "$from" = "$REPO_ROOT" ] \
    || die "$command: this installation runs from $from, not from $REPO_ROOT, and from here LocalStack would be recreated. $lost. Run $from/scripts/test-ops.sh $command instead. $anyway"
  region="$(inspect_env "$PROJECT" localstack AWS_DEFAULT_REGION)" || die "cannot read the running LocalStack's settings"
  [ "$region" = "$(rendered localstack AWS_DEFAULT_REGION)" ] \
    || die "$command: AWS_REGION in $ENV_FILE changed, and LocalStack runs with $region. $lost. Put the old value back and run $command again. $anyway"
  die "$command: LocalStack's definition is not the one it runs with (another version of Docker Compose can read the same files differently). $lost. To keep the objects, take a backup first: scripts/test-ops.sh backup --stop, then stop, then reseed <backup-dir>. $anyway"
}

# Nothing was recreated yet, so a copy that cannot be made costs nothing: the
# deployed release opens again.
copy_refused() {
  rm -rf "${CARRY}.new"
  reopen_current
  die "$1; LocalStack was not recreated and the deployed release is open again"
}

# The bucket into $CARRY, with every writer stopped by the caller.
copy_out_bucket() {
  local bucket="$1" usage bytes free_kb
  rm -rf "${CARRY}.new"
  usage="$(object_store "$PROJECT" "$bucket" versions)" || copy_refused "upgrade: could not measure bucket $bucket"
  bytes="${usage#* }"
  free_kb="$(df -Pk "$STATE_DIR" | awk 'NR == 2 { print $4 }')" || free_kb=""
  [ -n "$free_kb" ] && [ "$((free_kb * 1024))" -gt "$bytes" ] \
    || copy_refused "upgrade: this upgrade recreates LocalStack, and the copy of bucket $bucket ($bytes bytes) does not fit in $STATE_DIR (${free_kb:-unknown} KiB free); free space there and run the upgrade again"
  mkdir -p "${CARRY}.new/objects"
  { object_store "$PROJECT" "$bucket" download "${CARRY}.new/objects" >/dev/null \
    && checkpoint_pins "$PROJECT" "$bucket" capture "${CARRY}.new/objects" >/dev/null; } \
    || copy_refused "upgrade: the objects of bucket $bucket could not be copied out"
  mv "${CARRY}.new" "$CARRY"
  log "upgrade: carrying $(find "$CARRY/objects" -type f | wc -l | tr -d ' ') object(s) of $bucket over the LocalStack recreate; the writers are stopped"
}

# $CARRY back into LocalStack. No writer ran since the copy, so an emptied
# LocalStack takes it whatever an interrupted run left there. The copy goes
# only once the bucket counts what it holds; until then the same upgrade, run
# again, starts here. The re-pin keeps the manifests it writes in
# $CARRY/repinned before the rows name them, so a run again finds what a
# committed row names even after LocalStack lost the bucket.
refill_bucket() {
  local bucket="$1" expected restored left
  left="the installation stays stopped and the copy stays in $CARRY — run the same upgrade again"
  expected="$(find "$CARRY/objects" -type f | wc -l | tr -d ' ')"
  ops_compose up -d --wait --wait-timeout "$WAIT_TIMEOUT_SEC" postgres \
    || die "upgrade: postgres did not come up; $left"
  # This release's LocalStack holding as many objects as the copy is an
  # earlier run's upload, whole: recreating it would empty that bucket. Only
  # the re-pin runs again, on what is there.
  if localstack_stays && [ "$(object_store "$PROJECT" "$bucket" count 2>/dev/null)" = "$expected" ]; then
    log "upgrade: $bucket already holds the $expected object(s) of the copy; LocalStack is not recreated"
    checkpoint_pins "$PROJECT" "$bucket" repin "$CARRY/objects" "$CARRY/repinned" >/dev/null \
      || die "the re-pin refused for the problems listed above. If one is an object in bucket $bucket that differs from the copy, restart the LocalStack container first (its S3 is in memory, so it comes back empty); $left"
  else
    ops_compose up -d --wait --wait-timeout "$WAIT_TIMEOUT_SEC" --force-recreate localstack \
      || die "upgrade: LocalStack did not come up; $left"
    fill_bucket "$bucket" "$CARRY/objects" "$left" "$CARRY/repinned"
  fi
  restored="$(object_store "$PROJECT" "$bucket" count)" || die "could not count the objects in $bucket; $left"
  [ "$restored" = "$expected" ] \
    || die "$restored objects in $bucket after the re-pin, the copy has $expected; $left"
  rm -rf "$CARRY"
  log "upgrade: $restored object(s) back in $bucket"
}

# The owner's password in the settings, for every checkpoint_pins from here
# on, those of the scripts this one runs included. The running postgres may
# have been made before the password was changed.
use_settings_password() {
  SETTINGS_PG_PASSWORD="$(rendered postgres POSTGRES_PASSWORD)"
  export SETTINGS_PG_PASSWORD
}

# Whether the target's migrate will take this database and its owner's
# password, asked while everything still runs: migrate itself runs with the
# writers stopped and pending.json written, and a refusal there would leave
# the installation down. The settings go by stdin: they hold the password.
check_migration_record() {
  local applied port said status=0
  port="$(published_port "$PROJECT" postgres 5432)" \
    || die "upgrade: postgres of '$PROJECT' publishes no port; nothing was upgraded"
  applied="$(mktemp)"
  if ! ops_compose exec -T postgres psql -v ON_ERROR_STOP=1 -X -q -At -F ' ' \
    -U "$(rendered postgres POSTGRES_USER)" -d "$(rendered postgres POSTGRES_DB)" \
    -c 'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at' </dev/null > "$applied"; then
    rm -f "$applied"
    die "upgrade: could not read which migrations the database has (above); nothing was upgraded"
  fi
  said="$(mktemp)"
  printf '%s' "$RENDER" | bun run "${REPO_ROOT}/scripts/lib/upgrade-migrations.ts" "$applied" "$port" >/dev/null 2>"$said" || status=$?
  # From a file, not through a cat this run may end before: what it says is
  # what the operator has to do.
  cat "$said" >&2
  rm -f "$applied" "$said"
  if [ "$status" = 0 ]; then
    use_settings_password
    return 0
  fi
  [ "$status" = "$EXIT_REFUSED" ] || die "upgrade: could not check whether migrate takes the database (above); nothing was upgraded"
  if [ -e "$PENDING" ]; then
    log "upgrade: an earlier run of this upgrade did not finish, and the installation may be stopped. To go to another release first, check out its source_commit, copy its release file over $PENDING, and run upgrade with that file"
  else
    log "upgrade: the installation still runs the release it had"
  fi
  exit "$EXIT_REFUSED"
}

upgrade() {
  local from_worker from_settings affected lost approved_list="" status=0 bucket="" pending_before=0
  take_lock
  load_current
  from_worker="$WORKER_IMAGE"
  from_settings="$SETTINGS_DIGEST"
  load_manifest "$MANIFEST"
  [ -r "$IDENTITY" ] || die "$IDENTITY is missing; it is written by deploy"
  preflight
  release_version
  release_runtime
  if [ "$STORE" = localstack ]; then
    bucket="$(rendered api S3_BUCKET)"
    if [ -d "$CARRY" ]; then
      # The database answers the check below; it may be down since that run.
      ops_compose up -d --wait --wait-timeout "$WAIT_TIMEOUT_SEC" --no-recreate postgres \
        || die "upgrade: postgres did not come up; run the same upgrade again"
    fi
  elif [ -n "$APPROVED_LOST" ]; then
    die "--approve-lost-files is for LocalStack, which loses its files in a restart; this installation is on $STORE"
  fi
  check_migration_record
  if [ "$STORE" = localstack ]; then
    if [ -d "$CARRY" ]; then
      # A run of this upgrade copied the bucket out and stopped before it was
      # back. The gate below reads the bucket, so it is refilled first.
      stop_all_but_stores
      refill_bucket "$bucket"
    else
      settle_lost_files "$bucket"
    fi
  fi
  affected="${STATE_DIR}/upgrade-$(date -u +%Y%m%dT%H%M%SZ).sessions"
  gate() {
    bun_script "$HELPER" upgrade-gate "$from_worker" "$WORKER_IMAGE" "$VERIFY_OUTPUT" "$affected" ${APPROVED:+"$APPROVED"}
  }
  READ_OBJECTS="$(mktemp)"
  VERIFY_OUTPUT="$(mktemp)"
  CLEANUPS+=('rm -f "$READ_OBJECTS" "$VERIFY_OUTPUT"')
  # First with the writers up, so neither a refusal nor reading every object
  # costs downtime.
  upgrade_affected_sessions "$from_worker" "$VERIFY_OUTPUT" "$affected" || die "could not list the sessions with uncollected checkpoints"
  gate >/dev/null || status=$?
  [ "$status" != "$EXIT_REFUSED" ] || exit "$EXIT_REFUSED"
  [ "$status" = 0 ] || die "upgrade gate failed"
  # From here until the new release is up and recorded, every command but
  # status and this same upgrade refuses: what runs may be neither release.
  [ ! -e "$PENDING" ] || pending_before=1
  cp "$MANIFEST" "$PENDING"
  if [ "$WORKER_IMAGE" != "$from_worker" ]; then
    # Again with no writer left: a checkpoint committed meanwhile, or by a
    # worker of the old image still running, is either on the approved list
    # or stops the upgrade.
    stop_writers
    upgrade_affected_sessions "$from_worker" "$VERIFY_OUTPUT" "$affected" || { reopen_current; die "could not list the sessions with uncollected checkpoints"; }
    status=0
    approved_list="$(gate)" || status=$?
    if [ "$status" != 0 ]; then
      log "upgrade: what the check found changed while the writers stopped; reopening the current release"
      reopen_current
      exit "$EXIT_REFUSED"
    fi
  fi
  if [ -n "$approved_list" ]; then
    jq -n --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg operator "$(id -un)" \
      --arg from "$from_worker" --arg to "$WORKER_IMAGE" --arg file "$APPROVED" \
      --arg sessions "$approved_list" \
      '{at: $at, operator: $operator, from_worker: $from, to_worker: $to, approval_file: $file,
        sessions: ($sessions | split("\n"))}' \
      > "${STATE_DIR}/approvals/$(date -u +%Y%m%dT%H%M%SZ)-upgrade.json"
    log "upgrade: $(printf '%s\n' "$approved_list" | grep -c .) session(s) approved to become INCOMPATIBLE_CHECKPOINT; recorded in ${STATE_DIR}/approvals"
  fi
  # What the gate counted on: the replaced image stays as the previous one.
  if [ "$WORKER_IMAGE" != "$from_worker" ]; then
    { printf '%s\n' "$from_worker" > "${PREVIOUS_WORKER}.new" && mv "${PREVIOUS_WORKER}.new" "$PREVIOUS_WORKER"; } \
      || die "upgrade: could not record the previous worker in $PREVIOUS_WORKER; nothing was started"
  fi
  # One that stays keeps its address, and then nothing more stops.
  if [ "$STORE" = localstack ] && ! localstack_stays; then stop_all_but_stores; fi
  # LocalStack as this release defines it, before any writer starts.
  if [ "$STORE" = localstack ] && names_objects; then
    if localstack_stays; then
      ops_compose up -d --wait --wait-timeout "$WAIT_TIMEOUT_SEC" postgres localstack \
        || die "upgrade: postgres and LocalStack did not come up; run the same upgrade again"
    else
      copy_out_bucket "$bucket"
      refill_bucket "$bucket"
    fi
    # Whatever the comparison above said: a container compose recreated
    # after all left the bucket empty, and nothing can be put back.
    if bucket_lost "$bucket"; then
      stop_writers
      [ "$pending_before" = 1 ] || rm -f "$PENDING"
      lost="${affected%.sessions}.lost"
      list_lost "$bucket" "$lost"
      lost_refusal "$bucket" "$lost"
    fi
  fi
  # Before the apps, as deploy: a run that stops in them is run again under it.
  keep_conversation_runtime_choice
  forget_stopped_addresses
  start_apps
  # The document seeded the empty installation at deploy; the console keeps
  # the settings since, so a changed one is not imported.
  [ "$SETTINGS_DIGEST" = "$from_settings" ] \
    || log "upgrade: the settings document changed; it is not imported into a deployed installation, so change settings in the console"
  record_release "$MANIFEST" upgrade
  rm -f "$PENDING"
  log "upgrade: done"
}

# The deployed release up again on the volumes it left, and how a changed env
# file reaches a running one: compose recreates the containers whose settings
# changed, with no upgrade. Refused where nothing
# was deployed and while an upgrade is unfinished (load_current): both need
# deploy or upgrade, not this.
start() {
  [ -r "$CURRENT" ] || die "no release is deployed ($CURRENT); deploy one first"
  take_lock
  load_current
  [ -r "$IDENTITY" ] || die "$IDENTITY is missing; it is written by deploy"
  preflight
  if [ "$STORE" = localstack ]; then
    if [ -z "$(ops_compose ps -q localstack)" ]; then
      log "start: LocalStack was down, so its in-memory bucket is empty; the API gives up the checkpoints it held and their sessions wait in recovery_required. reseed, not start, puts the objects of a backup --stop back (https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/try-locally/)"
    else
      refuse_localstack_recreate start "To give up what the sessions saved and start from here: scripts/test-ops.sh stop, then start"
    fi
  fi
  keep_conversation_runtime_choice
  forget_stopped_addresses
  start_apps
  printf '%s start by %s: source %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(id -un)" "$SOURCE_COMMIT" \
    >> "${STATE_DIR}/history.log"
  log "start: done"
}

# Containers and networks go, volumes stay: the compose down of the
# single-server page, without the env file and image variables typed by hand.
stop() {
  [ -r "$CURRENT" ] || die "no release is deployed ($CURRENT); there is nothing to stop"
  take_lock
  load_current
  render
  check_identity
  stop_writers
  ops_compose down --remove-orphans
  printf '%s stop by %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(id -un)" >> "${STATE_DIR}/history.log"
  log "stop: done; the volumes stay — bring it back with scripts/test-ops.sh start"
}

status_report() {
  local role root
  load_current
  render
  check_identity
  ops_compose ps
  echo "release: $(jq -c . "$CURRENT")"
  echo "object store: $STORE"
  [ ! -e "$PENDING" ] || echo "UNFINISHED upgrade to: $(jq -c . "$PENDING")"
  echo "readyz: $(readyz)"
  for role in scheduler reconciler; do
    if ops_compose exec -T "$role" bun run apps/control-host/src/main.ts "$role" --health </dev/null >/dev/null 2>&1; then
      echo "$role: healthy"
    else
      echo "$role: UNHEALTHY (docker compose logs $role)"
    fi
  done
  echo "sessions with uncollected checkpoints: $(uncollected_sessions | grep -c . || true)"
  root="$(docker info --format '{{.DockerRootDir}}')"
  df -h "$root"
}

# The link is made inside the API container into a 0600 file there, copied to
# --out on this host and removed from the container. ln makes --out only if
# it does not exist, from a 0600 mktemp file beside it, so a file the operator
# already has is never replaced; a directory that appears at --out meanwhile
# would take the link inside it, so that is undone and refused. This terminal
# shows the file and the expiry.
setup_link() {
  local inner printed expires tmp status=0
  load_current
  render
  check_identity
  inner="/tmp/werft-bootstrap-owner-$$.json"
  printed="$(ops_compose exec -T api bun run apps/control-host/src/main.ts admin bootstrap-owner \
    --email "$SETUP_EMAIL" --out "$inner" </dev/null)" || exit $?
  expires="$(printf '%s\n' "$printed" | sed -n 's/^expires_at: //p')"
  tmp="$(mktemp "$(dirname -- "$SETUP_OUT")/.setup-link.XXXXXX")" || status=$?
  if [ "$status" = 0 ]; then
    { ops_compose exec -T api cat "$inner" </dev/null >"$tmp" && ln "$tmp" "$SETUP_OUT"; } || status=$?
    if [ -d "$SETUP_OUT" ]; then
      rm -f "$SETUP_OUT/${tmp##*/}"
      status=1
    fi
    rm -f "$tmp"
  fi
  ops_compose exec -T api rm -f "$inner" </dev/null || true
  [ "$status" = 0 ] \
    || die "setup-link: the link could not be written to $SETUP_OUT; run setup-link again, which replaces the link"
  log "setup-link: file: $SETUP_OUT"
  log "setup-link: expires_at: $expires"
}

# The upgrade to an earlier release may recreate LocalStack, and gives the moved
# files new versions there without writing them into model_call_archives. An S3
# bucket keeps its versions.
refuse_rollback_of_moved_calls() {
  local moved
  [ "$STORE" = localstack ] || return 0
  moved="$(database_answer "SELECT count(*) FROM model_call_archives")" \
    || die "backup: could not tell whether model calls were moved to LocalStack; nothing was stopped"
  [ "$moved" = 0 ] \
    || die "backup: model calls were moved to LocalStack ($moved file(s)). After a rollback the days they are of may be unreadable and the next upgrade refused, so stay on this release; nothing was stopped (https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#moved-calls-no-rollback)"
}

# Where the database does not take the settings' password, the one the
# container was made with is what is left to try.
try_settings_password() {
  local port
  if port="$(published_port "$PROJECT" postgres 5432)" \
    && printf '%s' "$RENDER" | bun run "${REPO_ROOT}/scripts/lib/database-login.ts" "$port" >/dev/null 2>&1; then
    use_settings_password
  fi
}

# The way out of a rollback refuse_rollback_of_moved_calls would have stopped.
repin_moved_calls() {
  take_lock
  load_current
  render
  check_identity
  if [ "$STORE" = s3 ]; then
    log "repin-moved-calls: nothing to put right; an S3 bucket keeps its versions over a rollback"
    return 0
  fi
  [ -z "$BACKUP_DIR" ] || [ -d "$BACKUP_DIR/objects" ] || die "$BACKUP_DIR is not a backup (no objects/)"
  try_settings_password
  checkpoint_pins "$PROJECT" "$(rendered api S3_BUCKET)" repin-moved-calls ${BACKUP_DIR:+"$BACKUP_DIR/objects"} \
    || die "repin-moved-calls: the database was not changed, for the problems listed above (https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#moved-calls-unreadable)"
  log "repin-moved-calls: done; nothing was stopped"
}

backup() {
  local bucket running service was_running=()
  take_lock
  load_current
  render
  check_identity
  [ "$BEFORE_ROLLBACK" = 0 ] || refuse_rollback_of_moved_calls
  bucket="$(rendered api S3_BUCKET)"
  try_settings_password
  if [ "$STOP" = 1 ]; then
    log "backup: writers stay stopped (--stop); after the restart, run reseed with this backup"
  else
    running="$(ops_compose ps --services --status running --status restarting)" \
      || die "docker compose ps failed; cannot tell what to start again after the backup, so nothing was stopped"
    for service in api slack scheduler reconciler maintenance; do
      if grep -qxF "$service" <<<"$running"; then was_running+=("$service"); fi
    done
    CLEANUPS+=("reopen_running ${was_running[*]-}")
  fi
  if [ "$BEFORE_ROLLBACK" = 1 ]; then stop_all_but_stores; else stop_writers; fi
  if [ "$STORE" = s3 ]; then
    with_api_store "${REPO_ROOT}/scripts/backup.sh" --project "$PROJECT" --out "${STATE_DIR}/backups" \
      --bucket "$bucket" --object-store env
  else
    "${REPO_ROOT}/scripts/backup.sh" --project "$PROJECT" --out "${STATE_DIR}/backups" \
      --bucket "$bucket" --object-store localstack
  fi
  # For the upgrade of the earlier release, whose script may not do it.
  [ "$BEFORE_ROLLBACK" = 0 ] || forget_stopped_addresses
}

# The objects a LocalStack installation lost in a restart, put back from a
# backup the way scripts/restore.sh fills a new bucket: create-only upload,
# then every checkpoint re-pinned to its new version and held. The database
# is the installation's own and must not have moved on since the backup
# (backup --stop before a planned restart): the re-pin checks every
# uncollected checkpoint against the uploaded bytes before it writes, and
# refuses otherwise. A failure leaves the writers stopped; reset is then
# what is left.
# An emptied bucket filled from <dir>, a backup's objects/: create-only
# upload, then every checkpoint re-pinned to its new version and held. <left>
# says what the operator has when a step refuses; [<recorded>] is handed to
# the re-pin (checkpoint-pins-cli.ts).
fill_bucket() {
  local bucket="$1" dir="$2" left="$3" recorded="${4:-}" manifest_keys skip
  manifest_keys="$(ops_compose exec -T postgres psql -v ON_ERROR_STOP=1 -X -q -At \
    -U "$(rendered postgres POSTGRES_USER)" -d "$(rendered postgres POSTGRES_DB)" \
    -c "SELECT DISTINCT manifest_ref FROM checkpoints WHERE collected_at IS NULL ORDER BY 1" </dev/null)" \
    || die "could not list the checkpoint manifests"
  skip="$(mktemp)"
  CLEANUPS+=("rm -f '$skip'")
  printf '%s\n' "$manifest_keys" > "$skip"
  object_store "$PROJECT" "$bucket" upload "$dir" "$skip" >/dev/null \
    || die "the upload stopped; $left"
  checkpoint_pins "$PROJECT" "$bucket" repin "$dir" ${recorded:+"$recorded"} >/dev/null \
    || die "the re-pin refused for the problems listed above; $left"
}

reseed() {
  local bucket expected restored usage
  take_lock
  load_current
  render
  check_identity
  [ "$STORE" = localstack ] || die "reseed refills a LocalStack installation's bucket; this one is on $STORE"
  check_render
  [ -r "$BACKUP_DIR/manifest.json" ] || die "$BACKUP_DIR is not a backup (no manifest.json)"
  verify_checksums "$BACKUP_DIR" || die "SHA256SUMS mismatch in $BACKUP_DIR; the bundle is damaged or edited"
  schema_check "$BACKUP_DIR/manifest.json" || die "the backup's schema is not this release's"
  bucket="$(rendered api S3_BUCKET)"
  [ "$(jq -r '.source.project' "$BACKUP_DIR/manifest.json")" = "$PROJECT" ] \
    && [ "$(jq -r '.objects.bucket' "$BACKUP_DIR/manifest.json")" = "$bucket" ] \
    || die "$BACKUP_DIR is not a backup of project $PROJECT and bucket $bucket"
  # An emptied LocalStack has nothing to lose to a recreate.
  if [ -n "$(ops_compose ps -q localstack)" ]; then
    usage="$(object_store "$PROJECT" "$bucket" versions)" || die "could not read bucket $bucket in LocalStack"
    [ "${usage%% *}" = 0 ] || refuse_localstack_recreate reseed
  fi
  stop_writers
  ops_compose up -d --wait --wait-timeout "$WAIT_TIMEOUT_SEC" postgres localstack
  # Empty, or this is not the restart it is meant for: the upload is
  # create-only and would stop at the first key anyway.
  object_store "$PROJECT" "$bucket" check-target \
    || die "bucket $bucket in LocalStack is not empty; reseed only refills it after a restart"
  object_store "$PROJECT" "$bucket" create-only-check \
    || die "bucket $bucket does not refuse a second create-only write"
  fill_bucket "$bucket" "$BACKUP_DIR/objects" "the installation stays stopped — reset it (https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/try-locally/)"
  expected="$(jq -r '.objects.count' "$BACKUP_DIR/manifest.json")"
  restored="$(object_store "$PROJECT" "$bucket" count)" || die "could not count the objects in $bucket"
  [ "$restored" = "$expected" ] \
    || die "$restored objects in $bucket after the re-pin, the backup has $expected; the installation stays stopped"
  forget_stopped_addresses
  start_apps
  printf '%s reseed by %s: %s objects from %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(id -un)" "$restored" "$BACKUP_DIR" \
    >> "${STATE_DIR}/history.log"
  log "reseed: $restored objects back in $bucket; the installation is up"
}

# Everything of this installation goes: containers, volumes (database, and in
# LocalStack whatever is left), the workers and workspace volumes the scheduler
# made, and the recorded release. Keys are gone with the database.
reset() {
  local installation volume_namespace old
  take_lock
  load_current
  render
  check_identity
  installation="$(rendered scheduler EXECUTION_INSTALLATION_ID)"
  volume_namespace="$(rendered scheduler EXECUTION_VOLUME_LABEL_NAMESPACE)"
  log "reset: deleting project $PROJECT (installation $installation): its containers, networks and volumes, the database included. An S3 bucket's objects, the env file and backups stay"
  # With the runtime's overlay, turned off or not: down -v removes the volume
  # and network of the files it is given alone.
  CONVERSATION_RUNTIME=1
  ops_compose down -v --remove-orphans
  docker ps -aq --filter "label=werft.installation=${installation}" | xargs -r docker rm -f >/dev/null
  docker network ls -q --filter "label=werft.installation=${installation}" | xargs -r docker network rm >/dev/null
  docker volume ls -q --filter "label=${volume_namespace:-werft}.installation=${installation}" | xargs -r docker volume rm >/dev/null
  old="${STATE_DIR}/reset-$(date -u +%Y%m%dT%H%M%SZ).json"
  mv "$CURRENT" "$old"
  rm -f "$IDENTITY" "$PENDING" "$CONVERSATION_RUNTIME_OFF"
  rm -rf "$CARRY"
  printf '%s reset by %s: project %s, release %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(id -un)" "$PROJECT" "$old" \
    >> "${STATE_DIR}/history.log"
  log "reset: done; deploy again with scripts/test-ops.sh deploy $old, then issue keys again"
}

restore_drill() {
  local log_file status=0
  if [ "$STORE" = s3 ]; then
    [ -n "$DRILL_BUCKET" ] || die "restore-drill on s3 needs --bucket, a new empty Object Lock bucket"
  else
    [ -z "$DRILL_BUCKET" ] || die "restore-drill on localstack restores into the drill's own LocalStack; drop --bucket"
  fi
  take_lock
  load_current
  render
  check_identity
  # Globals, not locals: the cleanup reads them at exit, and an empty
  # project name would make compose fall back to the local stack's.
  DRILL="${PROJECT}-drill-$(date -u +%Y%m%dt%H%M%Sz)-$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')"
  ! project_has_resources "$DRILL" || die "project $DRILL already exists"
  log_file="${STATE_DIR}/restore-drills/${DRILL}.log"
  # restore.sh runs migrate from the local layer, which would build the
  # control-host image from this checkout. The released one, under the name
  # compose looks for first, is what this installation migrates with.
  MIGRATE_IMAGE="${DRILL}-migrate"
  docker tag "$API_IMAGE" "$MIGRATE_IMAGE"
  # With --keep the drill's containers still use it; the tag then stays.
  CLEANUPS+=('docker rmi "$MIGRATE_IMAGE" >/dev/null 2>&1 || true')
  [ "$KEEP" = 1 ] \
    || CLEANUPS+=('docker compose -p "$DRILL" -f "${REPO_ROOT}/infra/compose.yml" down -v >/dev/null 2>&1')
  if [ "$STORE" = s3 ]; then
    log "restore-drill: $BACKUP_DIR into project $DRILL and bucket $DRILL_BUCKET; log $log_file"
    {
      with_api_store "${REPO_ROOT}/scripts/restore.sh" "$BACKUP_DIR" --into "$DRILL" --object-store env \
        --bucket "$DRILL_BUCKET" --port-base "$PORT_BASE" ${ALLOW_MISSING_DELETIONS:+"$ALLOW_MISSING_DELETIONS"} \
        && with_api_store "${REPO_ROOT}/scripts/verify-restore.sh" --project "$DRILL" --object-store env \
          --bucket "$DRILL_BUCKET"
    } 2>&1 | tee "$log_file" || status=$?
  else
    # The drill's own LocalStack, under the backup's bucket name.
    DRILL_BUCKET="$(jq -r '.objects.bucket' "$BACKUP_DIR/manifest.json")" || die "$BACKUP_DIR has no readable manifest.json"
    log "restore-drill: $BACKUP_DIR into project $DRILL and its own LocalStack; log $log_file"
    {
      "${REPO_ROOT}/scripts/restore.sh" "$BACKUP_DIR" --into "$DRILL" --port-base "$PORT_BASE" \
        ${ALLOW_MISSING_DELETIONS:+"$ALLOW_MISSING_DELETIONS"} \
        && "${REPO_ROOT}/scripts/verify-restore.sh" --project "$DRILL" --bucket "$DRILL_BUCKET"
    } 2>&1 | tee "$log_file" || status=$?
  fi
  if [ "$status" = 0 ]; then
    echo "restore-drill: PASSED" | tee -a "$log_file"
  else
    echo "restore-drill: FAILED (exit $status)" | tee -a "$log_file"
  fi
  printf '%s restore-drill by %s: %s from %s into %s: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(id -un)" \
    "$([ "$status" = 0 ] && echo passed || echo FAILED)" "$BACKUP_DIR" "$DRILL_BUCKET" "$log_file" \
    >> "${STATE_DIR}/history.log"
  [ "$KEEP" = 0 ] || log "restore-drill: kept project $DRILL; tear it down with docker compose -p $DRILL -f infra/compose.yml down -v"
  return "$status"
}

# A new env file from the example: random secrets, the console origin and
# the values given, and on s3 the API's key from the environment, never from
# the command line. The values reach awk through its environment, not its
# arguments, which ps shows, and none is printed. ln makes the file only if
# nothing is there: a replaced PLATFORM_SECRET_KEY would leave every stored
# credential unreadable.
random_hex() {
  local hex
  hex="$(od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n')"
  [ "${#hex}" = "$(($1 * 2))" ] || die "init-config: could not read $1 random bytes from /dev/urandom"
  printf '%s' "$hex"
}

init_port() {
  [[ "$2" =~ ^[1-9][0-9]{0,4}$ ]] && [ "$2" -le 65535 ] || die "init-config: $1 must be a port from 1 to 65535: '$2'"
}

init_config() {
  local example="${REPO_ROOT}/infra/test-ops.env.example" store="${TEST_OPS_OBJECT_STORE:-localstack}"
  local dir key_id="" key="" name
  local -a values=()
  [[ "$INIT_ORIGIN" =~ ^(https://([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\])|http://(127\.0\.0\.1|localhost|\[::1\]))(:([0-9]+))?$ ]] \
    || die "init-config: --console-origin must be an https origin, https://<host>[:<port>] with no path or trailing /, or http on 127.0.0.1, localhost or [::1] for an SSH tunnel: '$INIT_ORIGIN'"
  [ -z "${BASH_REMATCH[6]}" ] || init_port "the port of --console-origin" "${BASH_REMATCH[6]}"
  [ -z "$INIT_API_PORT" ] || init_port --api-port "$INIT_API_PORT"
  [ -z "$INIT_POSTGRES_PORT" ] || init_port --postgres-port "$INIT_POSTGRES_PORT"
  [ -z "$INIT_LOCALSTACK_PORT" ] || init_port --localstack-port "$INIT_LOCALSTACK_PORT"
  [[ "$INIT_INSTALLATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] && [ "$INIT_INSTALLATION_ID" != local ] \
    || die "init-config: --installation-id must be letters, digits and . _ - and not local (the local stack's): '$INIT_INSTALLATION_ID'"
  [[ "$INIT_SETTINGS_DOCUMENT" =~ ^/[A-Za-z0-9_./-]+$ ]] \
    || die "init-config: --settings-document must be an absolute path of letters, digits and . _ - /: '$INIT_SETTINGS_DOCUMENT'"
  case "$store" in
    localstack)
      [ -z "$INIT_REGION$INIT_BUCKET" ] || die "init-config: --aws-region and --s3-bucket are for TEST_OPS_OBJECT_STORE=s3; LocalStack needs neither"
      ;;
    s3)
      [ -n "$INIT_REGION" ] && [ -n "$INIT_BUCKET" ] || die "init-config: TEST_OPS_OBJECT_STORE=s3 needs --aws-region and --s3-bucket"
      [ -z "$INIT_LOCALSTACK_PORT" ] || die "init-config: --localstack-port is for TEST_OPS_OBJECT_STORE=localstack"
      [[ "$INIT_REGION" =~ ^[a-z0-9-]+$ ]] || die "init-config: --aws-region is not an AWS region name: '$INIT_REGION'"
      [[ "$INIT_BUCKET" =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ ]] || die "init-config: --s3-bucket is not an S3 bucket name: '$INIT_BUCKET'"
      key_id="${AWS_ACCESS_KEY_ID:-}"
      key="${AWS_SECRET_ACCESS_KEY:-}"
      [ -n "$key_id" ] && [ -n "$key" ] \
        || die "init-config: on s3 the API's key comes from AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in this shell's environment, never the command line; export both first"
      [[ "$key_id" =~ ^[A-Za-z0-9]+$ ]] && [[ "$key" =~ ^[A-Za-z0-9/+=]+$ ]] \
        || die "init-config: AWS_ACCESS_KEY_ID or AWS_SECRET_ACCESS_KEY holds a character an AWS key does not (the value is not shown)"
      ;;
    *) die "TEST_OPS_OBJECT_STORE must be localstack or s3, not '$store'" ;;
  esac
  [ -r "$example" ] || die "init-config: $example not found"
  [ ! -e "$ENV_FILE" ] && [ ! -L "$ENV_FILE" ] \
    || die "init-config: $ENV_FILE exists and is never replaced (its PLATFORM_SECRET_KEY reads the stored credentials); keep it, or set TEST_OPS_ENV_FILE to a new path"
  dir="$(cd "$(dirname -- "$ENV_FILE")" 2>/dev/null && pwd -P)" \
    || die "init-config: the directory of $ENV_FILE does not exist; make it yours first: sudo install -d -m 755 -o \"\$USER\" $(dirname -- "$ENV_FILE")"
  [ -w "$dir" ] \
    || die "init-config: $(id -un) cannot write in $dir; make it yours first: sudo install -d -m 755 -o \"\$USER\" $dir"
  case "$dir/" in
    "$(cd "$REPO_ROOT" && pwd -P)"/*) die "init-config: $ENV_FILE is inside the checkout or bundle; keep it outside" ;;
  esac
  values=(
    "EXECUTION_INSTALLATION_ID=${INIT_INSTALLATION_ID}"
    "POSTGRES_PASSWORD=$(random_hex 16)"
    "POSTGRES_APP_PASSWORD=$(random_hex 16)"
    "EGRESS_AUTHORIZER_TOKEN=$(random_hex 24)"
    "PLATFORM_SECRET_KEY=$(random_hex 32)"
    "PLATFORM_SETTINGS_DOCUMENT=${INIT_SETTINGS_DOCUMENT}"
    "CONSOLE_ORIGIN=${INIT_ORIGIN}"
  )
  [ -z "$INIT_API_PORT" ] || values+=("TEST_OPS_API_PORT=${INIT_API_PORT}")
  [ -z "$INIT_POSTGRES_PORT" ] || values+=("TEST_OPS_POSTGRES_PORT=${INIT_POSTGRES_PORT}")
  [ -z "$INIT_LOCALSTACK_PORT" ] || values+=("TEST_OPS_LOCALSTACK_PORT=${INIT_LOCALSTACK_PORT}")
  if [ "$store" = s3 ]; then
    values+=("AWS_REGION=${INIT_REGION}" "S3_BUCKET=${INIT_BUCKET}"
      "AWS_ACCESS_KEY_ID=${key_id}" "AWS_SECRET_ACCESS_KEY=${key}")
  fi
  # The EXIT trap runs on an interrupt too, so no copy of the secrets stays.
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  # Registered before the file is there: a signal while mktemp runs is taken
  # as soon as the name is set.
  INIT_TMP=""
  CLEANUPS+=('[ -z "$INIT_TMP" ] || rm -f "$INIT_TMP"')
  INIT_TMP="$(mktemp "${dir}/.test-ops-init.XXXXXX")" || die "init-config: cannot create a file in $dir"
  # Each value replaces the first line, set or commented out, of its name;
  # one the example lacks goes at the end.
  INIT_VALUES="$(printf '%s\n' "${values[@]}")" awk '
    BEGIN {
      n = split(ENVIRON["INIT_VALUES"], lines, "\n")
      for (i = 1; i <= n; i++) {
        if (lines[i] == "") continue
        eq = index(lines[i], "=")
        name = substr(lines[i], 1, eq - 1)
        value[name] = substr(lines[i], eq + 1)
        order[++count] = name
      }
    }
    {
      line = $0
      sub(/^# ?/, "", line)
      if (match(line, /^[A-Z][A-Z0-9_]*=/)) {
        name = substr(line, 1, RLENGTH - 1)
        if ((name in value) && !(name in done)) { print name "=" value[name]; done[name] = 1; next }
      }
      print
    }
    END {
      for (i = 1; i <= count; i++) {
        if (order[i] in done) continue
        if (!added++) print "\n# Set by scripts/test-ops.sh init-config."
        print order[i] "=" value[order[i]]
      }
    }' "$example" >"$INIT_TMP" || die "init-config: could not write the settings (the example is unreadable or awk failed)"
  for name in POSTGRES_PASSWORD POSTGRES_APP_PASSWORD EGRESS_AUTHORIZER_TOKEN PLATFORM_SECRET_KEY CONSOLE_ORIGIN; do
    [ "$(grep -c "^${name}=." "$INIT_TMP")" = 1 ] || die "init-config: the written settings do not set $name once; nothing was installed"
  done
  chmod 600 "$INIT_TMP"
  # A directory that appeared at the path meanwhile would take the link
  # inside it, so that is undone and refused.
  if ! ln "$INIT_TMP" "$ENV_FILE" 2>/dev/null || [ -d "$ENV_FILE" ]; then
    [ ! -d "$ENV_FILE" ] || rm -f "${ENV_FILE}/${INIT_TMP##*/}"
    die "init-config: $ENV_FILE appeared meanwhile or cannot be made; it was not replaced"
  fi
  log "init-config: wrote $ENV_FILE (0600, object store $store) with random POSTGRES_PASSWORD, POSTGRES_APP_PASSWORD, EGRESS_AUTHORIZER_TOKEN and PLATFORM_SECRET_KEY and CONSOLE_ORIGIN $INIT_ORIGIN; no value is shown"
  log "init-config: PLATFORM_SECRET_KEY decrypts the stored credentials; back the file up apart from this host"
}

# The deploy manifest of a GitHub Release's release-manifest.json plus the
# digest of the settings document. Needs neither the env file nor a host.
make_manifest() {
  [ -r "$MANIFEST" ] || die "release manifest $MANIFEST not found"
  [ -f "$SETTINGS_FILE" ] || die "settings document $SETTINGS_FILE not found"
  jq -e --arg digest "sha256:$(sha256_file "$SETTINGS_FILE")" '{
    source_commit: .commit,
    images: {
      control_host: (.images["control-host"] | "\(.image)@\(.digest)"),
      worker: (.images.worker | "\(.image)@\(.digest)"),
      egress_proxy: (.images["egress-proxy"] | "\(.image)@\(.digest)")
    },
    settings_digest: $digest
  }' "$MANIFEST" || die "$MANIFEST is not a release manifest"
}
if [ "$VERB" = manifest ]; then
  require_tools jq
  make_manifest
  exit 0
fi
if [ "$VERB" = init-config ]; then
  init_config
  exit 0
fi

check_env_file
# Deploy takes TEST_OPS_OBJECT_STORE (localstack by default) and records it;
# after that, the recorded one is the installation's.
STORE="$(sed -n 's/^object_store=//p' "$IDENTITY" 2>/dev/null || true)"
if [ -z "$STORE" ]; then
  STORE="${TEST_OPS_OBJECT_STORE:-localstack}"
elif [ -n "${TEST_OPS_OBJECT_STORE:-}" ] && [ "$TEST_OPS_OBJECT_STORE" != "$STORE" ]; then
  die "the installation was deployed on $STORE; moving it to $TEST_OPS_OBJECT_STORE is a reset and a new deploy (https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/single-server/)"
fi
case "$STORE" in
  localstack|s3) ;;
  *) die "TEST_OPS_OBJECT_STORE must be localstack or s3, not '$STORE'" ;;
esac
case "$VERB" in
  deploy|upgrade|backup|restore-drill|reseed|reset)
    mkdir -p "${STATE_DIR}/approvals" "${STATE_DIR}/backups" "${STATE_DIR}/restore-drills" \
      || die "cannot create the state directory $STATE_DIR (TEST_OPS_STATE_DIR)"
    ;;
esac
case "$VERB" in
  preflight)
    if [ -n "$MANIFEST" ]; then load_manifest "$MANIFEST"; else load_current; fi
    preflight
    ;;
  deploy) deploy ;;
  upgrade) upgrade ;;
  start) start ;;
  stop) stop ;;
  status) status_report ;;
  setup-link) setup_link ;;
  backup) backup ;;
  restore-drill) restore_drill ;;
  reseed) reseed ;;
  repin-moved-calls) repin_moved_calls ;;
  reset) reset ;;
esac
