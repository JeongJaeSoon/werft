#!/usr/bin/env bash
# Tells of a rehearsal of main (main-rehearsal.yml) that gives no answer: GitHub
# never started it, it hangs, or it waits for runners. One that ended with a
# failure is told by main-run-issue.sh.
#
# Main had images to rehearse 4 hours ago, longer than a rehearsal takes, so
# the last 12 hours have to hold a run that passed or failed. One that only
# made way for a newer commit has no `passed` job and is neither.
#
# usage: main-rehearsal-missing.sh
# env:   GH_REPO (owner/name), GH_TOKEN with actions:read and issues:write

set -euo pipefail

: "${GH_REPO:?GH_REPO must name the repository as owner/name}"
label=ci-main-rehearsal-failure
check="an answer within 12 hours"
runs="repos/${GH_REPO}/actions/workflows"
since=$(jq -nr 'now - 12 * 3600 | floor | todate')
until=$(jq -nr 'now - 4 * 3600 | floor | todate')

ended=$(gh api "${runs}/main-rehearsal.yml/runs?branch=main&status=completed&per_page=100&created=%3E%3D${since}" \
  --jq '.workflow_runs[] | "\(.id) \(.conclusion)"')
while read -r id conclusion; do
  [ -n "$id" ] || continue
  told=$(gh api --paginate "repos/${GH_REPO}/actions/runs/${id}/jobs?per_page=100" \
    --jq '.jobs[] | select(.name == "passed" and .conclusion != "skipped") | .name')
  if [ "$conclusion" = failure ] || [ -n "$told" ]; then
    echo "run ${id} ended ${conclusion}"
    exec "$(dirname "${BASH_SOURCE[0]}")/upsert-ci-issue.sh" passed "$label" "$check"
  fi
done <<<"$ended"

images=$(gh api "${runs}/images.yml/runs?event=push&branch=main&status=success&per_page=1&created=${since}..${until}" \
  --jq '.total_count')
if [ "$images" = 0 ]; then
  echo "main had nothing to rehearse"
  exit 0
fi

body=$(mktemp)
trap 'rm -f "$body"' EXIT
{
  echo "<!-- ${label} -->"
  echo "No rehearsal of main has passed or failed since ${since}, though main published images in that time. A release can only ship a commit whose rehearsal passed."
  echo
  echo "See [its runs](https://github.com/${GH_REPO}/actions/workflows/main-rehearsal.yml): one may hang or wait for runners. Start one with \`gh workflow run main-rehearsal.yml --ref main\`. The next that ends closes this."
} >"$body"
"$(dirname "${BASH_SOURCE[0]}")/upsert-ci-issue.sh" failed "$label" \
  "CI: the rehearsal of main does not pass" "$body" "$check"
