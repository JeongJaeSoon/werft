# Sourced by lib.sh, doctor.sh and down.sh: turn the run argument into a run
# directory. There is no default run: several sessions on one machine share
# the root, so "the last run" may be someone else's stack.
#   . run.sh <run id | verify-ap-<run id> | run dir>  → sets VERIFY_RUN_DIR
# Returns 1 for a protected run (protected.sh), 2 for no run.

# bash names a sourced file in BASH_SOURCE, zsh in $0.
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]:-$0}")/protected.sh" || return 1

_verify_refuse() {
  VERIFY_RUN_DIR=
  echo "verify: '$1' is the 4620 demo stack or werft-fresh; no docker command ran" >&2
}

verify_root=${VERIFY_AP_ROOT:-$(t=${TMPDIR:-/tmp}; echo "${t%/}")/verify-werft}

# Read-only: runs not yet torn down (rm-volumes.sh removes ports.yml) or with containers up.
verify_list_runs() {
  local state project up
  echo "live runs under $verify_root (run id, project, running containers):"
  # find, not a glob: lib.sh is also sourced from zsh, where an unmatched glob is an error.
  find "$verify_root" -mindepth 2 -maxdepth 2 -name state.env 2>/dev/null | sort | while read -r state; do
    project=$(sed -n 's/^export COMPOSE_PROJECT_NAME=//p' "$state")
    ! verify_protected "$project" || continue
    up=$(docker ps -q --filter "label=com.docker.compose.project=$project" 2>/dev/null | wc -l | tr -d ' ')
    [ "$up" != 0 ] || [ -f "$(dirname "$state")/ports.yml" ] || continue
    echo "  $(basename "$(dirname "$state")")  $project  $up"
  done
}

VERIFY_RUN_DIR=
# The argument first: a run with no state file makes this ask Docker.
if verify_protected "${1:-}" || verify_protected_docker; then
  _verify_refuse "${1:-} ${DOCKER_CONTEXT:-} ${DOCKER_HOST:-}"
  return 1
fi
case "${1:-}" in
  "") ;;
  */*) VERIFY_RUN_DIR=${1%/} ;;
  verify-ap-*) VERIFY_RUN_DIR=$verify_root/${1#verify-ap-} ;;
  *) VERIFY_RUN_DIR=$verify_root/$1 ;;
esac
if [ -z "$VERIFY_RUN_DIR" ] || [ ! -f "$VERIFY_RUN_DIR/state.env" ]; then
  echo "usage: lib.sh | doctor.sh | down.sh <run id | run dir>  (the run id up.sh printed; there is no default run)" >&2
  [ -n "${1:-}" ] && echo "no run state at '$VERIFY_RUN_DIR/state.env'" >&2
  verify_list_runs >&2
  VERIFY_RUN_DIR=
  return 2
fi
# Another run directory whose state names one. Judged on the values a shell
# reads, in a subshell, so a refused run leaves nothing in the caller's shell.
if (
  . "$VERIFY_RUN_DIR/state.env" >/dev/null 2>&1
  verify_protected "${COMPOSE_PROJECT_NAME:-} ${EXECUTION_INSTALLATION_ID:-}" ||
    verify_protected_docker
); then
  _verify_refuse "$VERIFY_RUN_DIR"
  return 1
fi
