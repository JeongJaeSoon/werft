# Sourced by run.sh, teardown-lib.sh and up.sh: what no verify script acts on.
# This machine's keep list names them, one per line (# starts a comment): a
# run id, a compose project, a Docker context or host. A value that contains a
# listed name is protected. With no list nothing is; with one that cannot be
# read everything is. run-state.mjs reads the same list for the .mjs helpers.
verify_keep_list=~/.config/werft-verify/keep

# True only when the list is known to be missing: not behind a folder that
# cannot be entered, nor a link whose target is gone.
verify_no_keep_list() {
  local folder
  for folder in ~/.config ~/.config/werft-verify; do
    [ -e "$folder" ] || [ -L "$folder" ] || return 0
    [ -d "$folder" ] && [ -x "$folder" ] || return 1
  done
  [ ! -e "$verify_keep_list" ] && [ ! -L "$verify_keep_list" ]
}

verify_protected() {
  local name
  ! verify_no_keep_list || return 1
  [ -f "$verify_keep_list" ] && [ -r "$verify_keep_list" ] || return 0
  while read -r name || [ -n "$name" ]; do
    # read trims spaces but not a CRLF file's \r.
    name=${name%"${name##*[![:space:]]}"}
    case "$name" in '' | '#'*) continue ;; esac
    case "${1:-}" in *"$name"*) return 0 ;; esac
  done <"$verify_keep_list"
  return 1
}

# The Docker endpoint the environment points the CLI at.
verify_protected_docker() {
  verify_protected "${DOCKER_CONTEXT:-} ${DOCKER_HOST:-}"
}

# For what deletes: a list missed because HOME is elsewhere must show.
verify_note_no_keep_list() {
  ! verify_no_keep_list ||
    echo "verify: this machine has no keep list ($verify_keep_list); no stack is protected" >&2
}
