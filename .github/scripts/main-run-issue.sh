#!/usr/bin/env bash
# Brings the issue of main's push runs, of its rehearsals, of the nightly
# NetworkPolicy run, or of the other scheduled runs, up to date with one finished attempt: a check that
# failed is recorded there, one that passed is cleared, and the rest stay as
# they were. So a green `Images` leaves a red `CI` check open.
#
# usage: main-run-issue.sh <run-id> <attempt>
# env:   WORKFLOW, CONCLUSION, EVENT of the run; GH_REPO (owner/name), GH_TOKEN
#        with actions:read, checks:read, pull-requests:read and issues:write

set -euo pipefail

scripts=$(dirname "${BASH_SOURCE[0]}")
export SIGNAL_RUN="$1/attempts/$2"
case "$EVENT:$WORKFLOW" in
  "schedule:K8s NetworkPolicy") label=ci-k8s-netpol-failure title="CI: K8s NetworkPolicy failed (nightly)" ;;
  *":Main rehearsal") label=ci-main-rehearsal-failure title="CI: the rehearsal of main does not pass" ;;
  schedule:*) label=ci-scheduled-failure title="CI: a scheduled check failed" ;;
  *) label=ci-main-failure title="CI: a push run on main failed" ;;
esac
body=$(mktemp)
trap 'rm -f "$body"' EXIT

if [ "$CONCLUSION" != success ]; then
  rc=0
  "$scripts/main-failure-body.sh" "$1" "$2" >"$body" || rc=$?
  case "$rc" in
    0)
      # The body, not main-run-checks.sh, tells what failed: in a cancelled run
      # it leaves out the gates that only failed because of the cancellation.
      failed=$(sed -nE 's/^- \[([^]]+)\]\(.*/\1/p' "$body" \
        | sed -E "s#^#${WORKFLOW}: #; s# [0-9]+/[0-9]+\)\$#)#; s#v[0-9]+\.[0-9]+\.[0-9]+#<release>#" | sort -u)
      printf '%s\n' "${failed:-$WORKFLOW}" | tr '\n' '\0' \
        | xargs -0 "$scripts/upsert-ci-issue.sh" failed "$label" "$title" "$body"
      ;;
    3) echo "Cancelled with no failed job: nothing to report." ;;
    *) exit "$rc" ;;
  esac
fi

# -r: with no check named, `passed` would clear them all.
"$scripts/main-run-checks.sh" "$WORKFLOW" "$CONCLUSION" "$1" "$2" \
  | sed -n $'s/^passed\t//p' | tr '\n' '\0' \
  | xargs -0 -r "$scripts/upsert-ci-issue.sh" passed "$label"
