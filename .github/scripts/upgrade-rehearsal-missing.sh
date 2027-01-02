#!/usr/bin/env bash
# Tells of a night without the upgrade from the last release (k8s-upgrade.yml).
#
# That workflow's own report job opens the issue for a night that failed, and
# can say nothing of one that GitHub never started, or that ended before the
# report. Here the last night has to have a run whose report job passed: what
# the upgrade came to was told, whichever it was. A run still going is left to
# the next look.
#
# usage: upgrade-rehearsal-missing.sh
# env:   GH_REPO (owner/name), GH_TOKEN with actions:read and issues:write

set -euo pipefail

: "${GH_REPO:?GH_REPO must name the repository as owner/name}"
label=ci-k8s-upgrade-failure
check="a run every night"
# A day, and the hours by which GitHub may start a scheduled run late.
since=$(jq -nr 'now - 30 * 3600 | floor | todate')

runs=$(gh api "repos/${GH_REPO}/actions/workflows/k8s-upgrade.yml/runs?event=schedule&branch=main&created=%3E%3D${since}&per_page=100" \
  --jq '.workflow_runs[] | "\(.id) \(.status)"')
going=""
while read -r id status; do
  [ -n "$id" ] || continue
  if [ "$status" != completed ]; then
    going=$id
    continue
  fi
  told=$(gh api "repos/${GH_REPO}/actions/runs/${id}/jobs?per_page=100" \
    --jq 'any(.jobs[]; .name == "report" and .conclusion == "success")')
  if [ "$told" = true ]; then
    echo "run ${id} told what the night came to"
    exec "$(dirname "${BASH_SOURCE[0]}")/upsert-ci-issue.sh" passed "$label" "$check"
  fi
done <<<"$runs"
if [ -n "$going" ]; then
  echo "run ${going} is still going"
  exit 0
fi

body=$(mktemp)
trap 'rm -f "$body"' EXIT
{
  echo "<!-- ${label} -->"
  echo "No nightly run of \`k8s-upgrade.yml\` since ${since} got as far as telling its result, so nothing says whether main can be upgraded to from the last release."
  echo
  echo "Run it with \`gh workflow run k8s-upgrade.yml --ref main\`. The next night that runs closes this."
} >"$body"
"$(dirname "${BASH_SOURCE[0]}")/upsert-ci-issue.sh" failed "$label" \
  "CI: the upgrade from the last release failed" "$body" "$check"
