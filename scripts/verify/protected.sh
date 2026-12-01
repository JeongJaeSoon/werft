# Sourced by run.sh, teardown-lib.sh and up.sh: what no verify script acts on,
# the long-lived 4620 demo stack and the werft-fresh machine. run-state.mjs
# holds the .mjs helpers' copy.
verify_protected() {
  case "${1:-}" in *20261031-094644-90075* | *werft-fresh*) return 0 ;; esac
  return 1
}

# The Docker endpoint the environment points the CLI at.
verify_protected_docker() {
  verify_protected "${DOCKER_CONTEXT:-} ${DOCKER_HOST:-}"
}
