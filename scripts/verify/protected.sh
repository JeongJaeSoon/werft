# Sourced by run.sh, teardown-lib.sh and up.sh: what no verify script acts on.
# This machine's keep list, ~/.config/werft/verify-keep, names them, one per
# line (# starts a comment): a run id, a compose project, a Docker context or
# host. A value that contains a listed name is protected. With no list nothing
# is; with one that cannot be read everything is. run-state.mjs reads the same
# list for the .mjs helpers.
verify_protected() {
  local name list=~/.config/werft/verify-keep
  [ -e "$list" ] || return 1
  [ -f "$list" ] && [ -r "$list" ] || return 0
  while read -r name || [ -n "$name" ]; do
    case "$name" in '' | '#'*) continue ;; esac
    case "${1:-}" in *"$name"*) return 0 ;; esac
  done <"$list"
  return 1
}

# The Docker endpoint the environment points the CLI at.
verify_protected_docker() {
  verify_protected "${DOCKER_CONTEXT:-} ${DOCKER_HOST:-}"
}
