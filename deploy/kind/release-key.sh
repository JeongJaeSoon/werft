# shellcheck shell=bash
# Sourced by smoke.sh, upgrade.sh and replicas.sh once their api forward
# answers: `kind_release_key <api url> <auth header file>` publishes the
# checks' agent as the first owner (deploy/kind/release.ts), writes the
# owner's key to the 0600 header file, the owner's session cookie (which
# answers requests: no key answers them) to <file>.approve, and
# sets KIND_AGENT_ID. The
# owner's password seed is read from the Secret up.sh made, a setup link
# from the api while no owner exists, and the key from the script's stdout:
# none reaches an argument or the log.
kind_release_key() {
  local api_url="$1" auth_file="$2" secret setup vars key approve
  { set +x; } 2>/dev/null
  secret="$(kubectl -n "$NAMESPACE" get secret werft -o 'go-template={{index .data "E2E_OWNER_SECRET" | base64decode}}')"
  [ -n "$secret" ] || { echo "the werft Secret holds no E2E_OWNER_SECRET (deploy/kind/up.sh writes it)" >&2; return 1; }
  setup="$(kind_setup_link_token "${fullname:?}")" || return 1
  vars="$(KIND_API_URL="$api_url" E2E_OWNER_SECRET="$secret" E2E_SETUP_TOKEN="$setup" bun "$(dirname "${BASH_SOURCE[0]}")/release.ts")" || return 1
  unset secret setup
  key="$(printf '%s\n' "$vars" | sed -n 's/^KIND_API_KEY=//p')"
  approve="$(printf '%s\n' "$vars" | sed -n 's/^KIND_APPROVE_COOKIE=//p')"
  KIND_AGENT_ID="$(printf '%s\n' "$vars" | sed -n 's/^KIND_AGENT_ID=//p')"
  unset vars
  [ -n "$key" ] && [ -n "$approve" ] && [ -n "$KIND_AGENT_ID" ] || { echo "the checks' agent was not published" >&2; return 1; }
  (umask 077 && printf 'Authorization: Bearer %s\n' "$key" >"$auth_file" &&
    printf 'Cookie: %s\nX-Requested-With: werft-web\n' "$approve" >"${auth_file}.approve")
  unset key approve
  export KIND_AGENT_ID
}

# shellcheck source=../../scripts/lib/setup-link-token.sh
. "$(dirname "${BASH_SOURCE[0]}")/../../scripts/lib/setup-link-token.sh"

# kind_setup_link_token <fullname>: the token of a new setup link from one api
# Pod, or nothing once an owner exists (the command issues none then). Fails
# with the reason when there is neither. A Pod not Ready yet and an exec the
# cluster dropped are tried three times; any other reason fails at once.
kind_setup_link_token() {
  local attempt status=1 why
  why="$(mktemp)"
  for attempt in 1 2 3; do
    if kind_setup_link_once "$1" 2>"$why" || grep -q 'A live owner exists' "$why"; then
      status=0
      break
    fi
    echo "no setup link, attempt ${attempt} of 3:" >&2
    cat "$why" >&2
    [ "$attempt" -lt 3 ] && grep -qE 'no Ready api Pod|error dialing backend|unable to upgrade connection|connection refused|i/o timeout|TLS handshake timeout|timeout exceeded when trying to connect' "$why" || break
    sleep "${KIND_SETUP_LINK_RETRY_SECONDS:-5}"
  done
  rm -f "$why"
  return "$status"
}

# The Pod is picked once: deploy/<name> picks again on every exec, and the file
# made in one Pod is not in another. It is a Ready Pod not being deleted: a
# Pod of a replaced ReplicaSet still reads Running while it terminates. The
# list is taken whole before grep reads it: in a pipe, grep -m 1 leaves at the
# first of two Pods, and a kubectl that writes the second after that dies of
# SIGPIPE; under pipefail that would read as no Pod.
kind_setup_link_once() {
  local pods pod
  # shellcheck disable=SC2016 # $name is the template's variable, not the shell's
  pods="$(kubectl -n "$NAMESPACE" get pod -l app.kubernetes.io/component=api -o go-template='{{range .items}}{{$name := .metadata.name}}{{if not .metadata.deletionTimestamp}}{{range .status.conditions}}{{if and (eq .type "Ready") (eq .status "True")}}{{$name}}{{"\n"}}{{end}}{{end}}{{end}}{{end}}')" || return 1
  pod="$(grep -m 1 -E "^$1-api-[a-z0-9]+-[a-z0-9]+$" <<<"$pods")" ||
    { echo "no Ready api Pod of $1" >&2; return 1; }
  setup_link_token "$E2E_OWNER_EMAIL" kubectl -n "$NAMESPACE" exec "pod/$pod" -c api --
}
