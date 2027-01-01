#!/usr/bin/env bash
# Deploys the docs site of a published release and waits for the outcome:
# `release-pages.sh <tag>`, with GH_REPO and GH_TOKEN (actions: write) set.
# A pages.yml run that does not pass fails this one, so a release whose site
# stayed on the version before does not read as complete. Run again, it starts
# another pages.yml run.
set -euo pipefail

repo="${GH_REPO:?}"
tag="${1:?usage: release-pages.sh <tag>}"

id="$(gh api -X POST "repos/${repo}/actions/workflows/pages.yml/dispatches" \
  -f "ref=${tag}" -F return_run_details=true --jq .workflow_run_id)"
[[ "$id" =~ ^[0-9]+$ ]] || { echo "::error::pages.yml was started at ${tag}, but the answer names no run" >&2; exit 1; }
run="https://github.com/${repo}/actions/runs/${id}"
echo "waiting for ${run}"

# The job's own limit ends a wait for a run that never does. One unread
# answer says nothing of the run, so it is asked again.
while :; do
  state="$(gh api "repos/${repo}/actions/runs/${id}" --jq '"\(.status) \(.conclusion)"')" || state=""
  case "$state" in
    "completed success") exit 0 ;;
    "completed "*)
      echo "::error::the docs site of ${tag} was not deployed: ${run} concluded ${state#completed }. Re-run this job to deploy it again" >&2
      exit 1
      ;;
  esac
  sleep "${PAGES_POLL_SECONDS:-15}"
done
