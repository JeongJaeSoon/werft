#!/usr/bin/env bash
# Reports each daily suite run that ended as anything but a success, once.
#
# The runs are the manual ci.yml runs on main whose actor is
# github-actions[bot], also when a person re-runs one or starts the scheduler
# by hand: daily-suites.yml is the only workflow that dispatches CI with the
# token, and another would land in this issue too. A run still going is left to
# the next check. Seven days are read each time, so a check that GitHub starts
# late or that fails loses nothing.
#
# An attempt counts as reported when an issue under the label, open or closed,
# carries its URL in the body or a comment. The label is the one the daily
# conformance run had before the other suites joined it.
#
# Exits 1 when a run could not be reported, after the others were.
#
# usage: daily-suite-failures.sh
# env:   GH_REPO (owner/name), GH_TOKEN with actions:read, checks:read,
#        pull-requests:read and issues:write

set -euo pipefail

: "${GH_REPO:?GH_REPO must name the repository as owner/name}"
label=ci-conformance-daily-failure
scripts=$(dirname "${BASH_SOURCE[0]}")
since=$(jq -nr 'now - 7 * 86400 | floor | todate')

runs=$(gh api "repos/${GH_REPO}/actions/workflows/ci.yml/runs?event=workflow_dispatch&branch=main&created=%3E%3D${since}&per_page=100" --paginate \
  --jq '.workflow_runs[] | select(.actor.login == "github-actions[bot]" and .status == "completed" and .conclusion != "success") | "\(.id) \(.run_attempt) \(.conclusion) \(.html_url)"')
[ -n "$runs" ] || exit 0

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
gh api "repos/${GH_REPO}/issues?labels=${label}&state=all&since=${since}&per_page=100" --paginate >"$scratch/issues"
jq -r '.[].body' "$scratch/issues" >"$scratch/reported"
for issue in $(jq '.[].number' "$scratch/issues"); do
  gh api "repos/${GH_REPO}/issues/${issue}/comments?since=${since}&per_page=100" --paginate \
    --jq '.[].body' >>"$scratch/reported"
done

failed=0
while read -r id attempt conclusion url; do
  ! grep -qF "${url}/attempts/${attempt})" "$scratch/reported" || continue
  rc=0
  "$scripts/main-failure-body.sh" "$id" "$attempt" >"$scratch/run" || rc=$?
  case "$rc" in
    0) ;;
    # Cancelled with no failed job: a suite that did not run all the same.
    3) printf '\n%s\n' "\`CI\` ended \`${conclusion}\` before any job failed ([run ${id}, attempt ${attempt}](${url}/attempts/${attempt}))." >"$scratch/run" ;;
    *) failed=1; continue ;;
  esac
  # The suite of each failed job line, `- [<job>](<url>)`: one a line.
  suites=$(sed -nE 's/^- \[(conformance|k8s-smoke|e2e|quickstart|workspace-quota|compose-scenes|otel-ingest|web-e2e|web-snapshots|test-ops)(-levels)?[] (].*/\1/p' "$scratch/run" | sort -u)
  {
    echo "<!-- ${label} -->"
    echo "A daily suite run on main's head (daily-suites.yml) did not pass."
    echo
    for suite in $suites; do
      echo "- failed: \`${suite}\`; reproduce with \`gh workflow run ci.yml --ref main -f only=${suite}\`"
    done
    [ -n "$suites" ] || echo "- failed: no suite job listed; see the run below"
    echo
    # The body's own marker line names the push-run signal.
    sed 1d "$scratch/run"
  } >"$scratch/body"
  "$scripts/upsert-ci-issue.sh" "$label" "CI: a daily suite failed on main" "$scratch/body" || failed=1
done < <(sort -n <<<"$runs")
exit "$failed"
