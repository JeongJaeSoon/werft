#!/usr/bin/env bash
# Start a verification stack of its own: scripts/local.sh up --fake-model
# under a fresh compose project, with every host port ephemeral (loopback)
# and the first owner's setup link. Prints the run directory on stdout
# and the run id on stderr; every later step names that run. Run it by its
# path, so that bash reads it, not as `zsh up.sh` or `sh up.sh`.
#
#   up.sh                      new project verify-ap-<run id>
#   up.sh infra/compose.x.yml  the same, with opt-in overlays on top
#   VERIFY_DEMO_ACCOUNTS=1 up.sh  include the local demo accounts and data
#   VERIFY_SLOT_LIMIT=5 up.sh  worker slots other than the default: 3, or 7 with the demo data
#   VERIFY_CONSOLE_PORT=41234 up.sh  the API and console on that loopback port, not an ephemeral one
#   VERIFY_STATE_VARS="A B" up.sh  keep these exported variables in the run's state: an overlay
#                              that requires them needs them in every later compose call, down included
#
# Each worker takes a network, and so an address pool entry, of its own, so
# the stack holds at most slots + 1 networks; up.sh stops before anything
# exists when Docker's pools cannot fit that.
set -euo pipefail

# shellcheck disable=SC1091
. "$(dirname "$0")/protected.sh"
for arg in "$@"; do
  ! verify_protected "$arg" || { echo "up.sh: '$arg' is the 4620 demo stack or werft-fresh; nothing was started" >&2; exit 1; }
done
! verify_protected_docker || { echo "up.sh: DOCKER_CONTEXT or DOCKER_HOST is the 4620 demo stack or werft-fresh; nothing was started" >&2; exit 1; }

demo=${VERIFY_DEMO_ACCOUNTS:-0}
# The demo data ends with six sessions holding a worker and stops a seventh;
# with fewer slots its seed waits on a queued session until it times out.
default_slots=3
[ "$demo" = 0 ] || default_slots=7
slots=${VERIFY_SLOT_LIMIT:-$default_slots}
# The worker-network limit counts the whole daemon, so the demo seed's six
# worker holders need more room than the default 4 or its seventh session
# stays queued.
default_network_limit=4
[ "$demo" = 0 ] || default_network_limit=8
case "$slots" in
  '' | 0* | *[!0-9]* | ?????*) echo "up.sh: VERIFY_SLOT_LIMIT must be a positive integer below 10000 (got '$slots')" >&2; exit 1 ;;
esac
console_port=${VERIFY_CONSOLE_PORT:-}
case "$console_port" in
  '') ;;
  0* | *[!0-9]* | ??????*) echo "up.sh: VERIFY_CONSOLE_PORT must be a port from 1 to 65535 (got '$console_port')" >&2; exit 1 ;;
  *) [ "$console_port" -le 65535 ] || { echo "up.sh: VERIFY_CONSOLE_PORT must be a port from 1 to 65535 (got '$console_port')" >&2; exit 1; } ;;
esac
# The state file is sourced by the shell scripts and parsed by the .mjs
# helpers (run-state.mjs). A value both read alike needs no quoting, so only
# such values are taken; the value itself is never echoed.
for name in ${VERIFY_STATE_VARS:-}; do
  case "$name" in
    *[!A-Z0-9_]* | [0-9]*) echo "up.sh: VERIFY_STATE_VARS takes variable names (got '$name')" >&2; exit 1 ;;
    # These are written after the run's own lines and would point the run at
    # another stack.
    COMPOSE_PROJECT_NAME | COMPOSE_FILE | EXECUTION_INSTALLATION_ID) echo "up.sh: VERIFY_STATE_VARS cannot set $name: up.sh names the run's stack" >&2; exit 1 ;;
  esac
  [ -n "${!name:-}" ] || { echo "up.sh: VERIFY_STATE_VARS names $name, which is not set" >&2; exit 1; }
  case "${!name}" in
    *[!A-Za-z0-9_.:/@%+=,-]*) echo "up.sh: VERIFY_STATE_VARS: the value of $name has a character the state file does not carry (letters, digits and _.:/@%+=,- only)" >&2; exit 1 ;;
  esac
done
"$(dirname "$0")/address-pool.sh" "$((slots + 1))" || {
  if [ "$?" = 1 ]; then
    echo "up.sh: nothing was started; down a stack you started, or start with a smaller VERIFY_SLOT_LIMIT" >&2
  else
    echo "up.sh: nothing was started; check that Docker answers, then run up.sh again" >&2
  fi
  exit 1
}

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
root=${VERIFY_AP_ROOT:-$(t=${TMPDIR:-/tmp}; echo "${t%/}")/verify-werft}
run_id=$(date +%Y%m%d-%H%M%S)-$$
run="$root/$run_id"
project="verify-ap-$(echo "$run_id" | tr -cd 'a-z0-9-')"
mkdir -p "$run/evidence"
chmod 700 "$run"

# The same overrides as tests/e2e/compose.yml: ephemeral loopback ports, so
# this stack never fights another one (this machine's 3000 may be taken);
# no service restarting on its own after a daemon crash, but the scheduler,
# reconciler and slack loops restarting on a failed exit, as the product's
# do after three failed passes in a row; at most VERIFY_EXECUTION_NETWORK_LIMIT
# worker networks on the daemon. Idle workers end after 120 seconds unless
# WORKER_IDLE_TIMEOUT_SEC says otherwise (the reasons are in that file): a
# console setting, which ap_store_keys (lib.sh) saves as the owner.
# fake-messages gets a memory limit too: without one, a leak or a heavy load
# lets it grow until the shared Docker VM's OOM killer picks it.
umask 077
cat >"$run/ports.yml" <<EOF
services:
  postgres:
    ports: !override
      - "127.0.0.1::5432"
  localstack:
    ports: !override
      - "127.0.0.1::4566"
  fake-git:
    ports: !override
      - "127.0.0.1::3000"
  fake-messages:
    mem_limit: 512m
    memswap_limit: 512m
  api:
    restart: "no"
    ports: !override
      - "127.0.0.1:${console_port}:3000"
  scheduler:
    restart: on-failure
    environment:
      EXECUTION_NETWORK_LIMIT: "${VERIFY_EXECUTION_NETWORK_LIMIT:-$default_network_limit}"
  egress-proxy:
    restart: "no"
  conversation-runtime:
    restart: "no"
  reconciler:
    restart: on-failure
  maintenance:
    restart: "no"
  slack:
    restart: on-failure
EOF

{
  printf 'VERIFY_RUN=%q\n' "$run"
  printf 'VERIFY_REPO=%q\n' "$repo"
  printf 'export COMPOSE_PROJECT_NAME=%q\n' "$project"
  printf 'export EXECUTION_INSTALLATION_ID=%q\n' "$project"
  printf 'export EXECUTION_SLOT_LIMIT=%q\n' "$slots"
  overlays=""
  for overlay in "$@"; do overlays="$overlays:$repo/$overlay"; done
  # compose.cleanup.yml: the run's one-line down also removes the scheduler's
  # workers, networks and workspace volumes (scripts/stack-cleanup/).
  printf 'export COMPOSE_FILE=%q\n' "$repo/compose.yaml:$run/ports.yml:$repo/scripts/verify/compose.cleanup.yml$overlays"
  for name in ${VERIFY_STATE_VARS:-}; do printf 'export %s=%s\n' "$name" "${!name}"; done
  # Per-run tags, as tests/e2e/run.sh does: the scheduler starts workers from
  # WORKER_IMAGE, so a shared :dev tag would let another stack's build
  # change what this one runs (and the reverse).
  printf 'export API_IMAGE=%q\n' "werft-control-host:$project"
  printf 'export WORKER_IMAGE=%q\n' "werft-worker:$project"
  printf 'export EGRESS_PROXY_IMAGE=%q\n' "werft-egress-proxy:$project"
  printf 'VERIFY_BUILT_FROM=%q\n' "$("$repo/scripts/verify/tree-id.sh" "$repo")"
} >"$run/state.env"
echo "VERIFY_WORKER_IDLE_SEC=${WORKER_IDLE_TIMEOUT_SEC:-120}" >>"$run/state.env"
echo "run: $run (project $project)" >&2
echo "run id: $run_id  (record it; later: lib.sh $run_id, doctor.sh $run_id, down.sh $run_id)" >&2

# shellcheck disable=SC1091
. "$run/state.env"
# Bootstrap runs start empty; demo verification explicitly opts in.
if ! LOCAL_DEMO_ACCOUNTS=$demo "$repo/scripts/local.sh" up --fake-model 2>&1 | tee "$run/evidence/up.log" >&2; then
  # A half-built run has images, volumes and networks nobody will name again.
  echo "up.sh: the stack did not come up; tearing down this run (evidence/up.log stays)" >&2
  "$(dirname "$0")/down.sh" "$run_id" || true
  exit 1
fi

# VERIFY_API in state.env, and the addresses an agent may read (no secrets)
# in state.json; ap_compose refreshes both when a port moves.
node "$repo/scripts/verify/run-urls.mjs" "$run" >/dev/null
# The first owner's one-time setup link, on an empty stack only (a demo run
# has its owner, and the command issues none). state.env keeps the part
# after #setup=; the console opens /bootstrap#setup=<it>.
# web-user.mjs bootstraps `owner` as owner@example.test.
# shellcheck source=../lib/setup-link-token.sh
. "$repo/scripts/lib/setup-link-token.sh"
if link=$(setup_link_token owner@example.test docker compose --profile apps exec -T api 2>/dev/null); then
  printf 'VERIFY_SETUP_TOKEN=%q\n' "$link" >>"$run/state.env"
fi
echo "run id: $run_id" >&2
echo "$run"
