# shellcheck shell=bash
# Sourced by smoke.sh and upgrade.sh, which have `k`, `fail` and `auth`: a repository
# whose setup the scheduler runs ahead of any session.

prepared_sql() { k exec deploy/postgres -- psql -U postgres -d sessions -Atqc "$1" </dev/null; }

# kind_uses_sample_app <api>: has the checks' agent work on sample-app and take
# packages, as its manager turns both on. Only a repository an agent uses is
# prepared.
kind_uses_sample_app() {
  local api="$1" ref
  ref="$(jq -rn '"r1." + ("sample-app" | @base64 | rtrimstr("=="))')"
  prepared_sql "UPDATE agents SET packages_enabled = true WHERE id = '${KIND_AGENT_ID}'"
  prepared_put "${api}/v1/agents/${KIND_AGENT_ID}/github/enabled" '{"enabled":true}'
  prepared_put "${api}/v1/agents/${KIND_AGENT_ID}/github/repository-access" \
    "$(jq -nc --arg r "$ref" '{repository: {ref: $r}, enabled: true}')"
}
prepared_put() {
  curl -sS --fail-with-body -X PUT "$1" -H @"${auth}.approve" -H 'Content-Type: application/json' \
    -H "Idempotency-Key: $(openssl rand -hex 16)" -d "$2" >/dev/null || fail "$1 was refused"
}

# kind_setup <command>: sample-app's branch says it is set up with this. No
# webhook comes here, so the branch is marked to be read at the next look.
kind_setup() {
  printf 'version: 1\nsetup:\n  - %s\n' "$(jq -nc --arg c "$1" '$c')" |
    k exec -i deploy/fake-git -- sh -euc '
      work="$(mktemp -d)"
      git clone -q /tmp/testkit-fake-github-*/agent/sample-app.git "$work"
      cd "$work"
      mkdir -p .werft
      cat >.werft/config.yaml
      echo built/ >.gitignore
      git add -A
      git -c user.name=kind -c user.email=kind@example.com commit -qm setup
      git push -q origin HEAD
      rm -rf "$work"'
  prepared_sql "UPDATE repository_environments SET tried_at = 'epoch'"
}

# kind_prepared <command> <state>: waits for the preparation that runs this
# command to be in that state, and sets prepared_id.
kind_prepared() {
  local seen="" _
  for _ in $(seq 1 150); do
    seen="$(prepared_sql "SELECT id || ' ' || state FROM environment_builds
      WHERE plan -> 'commands' ->> 0 = \$\$$1\$\$ ORDER BY started_at DESC LIMIT 1")"
    [ "${seen#* }" != "$2" ] || { prepared_id="${seen% *}"; return 0; }
    sleep 2
  done
  prepared_sql "SELECT to_jsonb(e) FROM repository_environments e"
  prepared_sql "SELECT to_jsonb(b) - 'nonce_hash' - 'token_hash' - 'trace_hash' FROM environment_builds b"
  fail "the preparation is '${seen}', not $2"
}
