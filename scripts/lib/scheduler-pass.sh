# shellcheck shell=bash
# Sourced. wait_scheduler_pass COMMAND...: returns once the scheduler has
# finished a pass begun after the call, read from its pass loop's status file
# through COMMAND (an exec into the scheduler, e.g. `docker compose exec -T
# scheduler`). Every pass reads the execution settings anew, so a setting
# saved before the call is the one the scheduler runs on from then.
wait_scheduler_pass() {
  local first now waited=0
  first=$("$@" cat /tmp/scheduler-status.json | jq -r .passes) || return 1
  # The pass running at the call may have begun before it; the one after
  # did not.
  while [ "$waited" -lt 200 ]; do
    now=$("$@" cat /tmp/scheduler-status.json | jq -r .passes) || return 1
    [ "$now" -ge $((first + 2)) ] && return 0
    sleep 1
    waited=$((waited + 1))
  done
  echo "wait_scheduler_pass: the scheduler finished no pass begun in 200 s" >&2
  return 1
}
