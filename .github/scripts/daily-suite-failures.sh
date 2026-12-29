#!/usr/bin/env bash
# Brings the issue of the daily suites up to date with their latest runs.
#
# The runs are the manual ci.yml runs on main whose actor is
# github-actions[bot], also when a person re-runs one or starts the scheduler
# by hand: daily-suites.yml is the only workflow that dispatches CI with the
# token, and another would land in this issue too. A run still going is left to
# the next look. Three days are read each time, so a look that GitHub starts
# late or that fails loses nothing.
#
# Each suite has a run of its own, and only the newest result of a check counts:
# a failure that a later run passed is over. A cancelled job counts as failed,
# for its suite did not run. upsert-ci-issue.sh leaves out what it has already
# recorded.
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
since=$(jq -nr 'now - 3 * 86400 | floor | todate')

runs=$(gh api "repos/${GH_REPO}/actions/workflows/ci.yml/runs?event=workflow_dispatch&branch=main&created=%3E%3D${since}&per_page=100" --paginate \
  --jq '.workflow_runs[] | select(.actor.login == "github-actions[bot]" and .status == "completed") | "\(.id) \(.run_attempt) \(.conclusion) \(.html_url)"')
[ -n "$runs" ] || exit 0

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
touch "$scratch/seen"
failed=0
while read -r id attempt conclusion url; do
  "$scripts/main-run-checks.sh" CI "$conclusion" "$id" "$attempt" >"$scratch/checks" || {
    failed=1
    continue
  }
  # What no newer run has told yet.
  awk -F '\t' 'FILENAME == ARGV[1] { seen[$2] = 1; next } !($2 in seen)' "$scratch/seen" "$scratch/checks" >"$scratch/new"
  cat "$scratch/new" >>"$scratch/seen"
  red=$(sed -n $'/^passed/!s/^[a-z]*\t//p' "$scratch/new")
  green=$(sed -n $'s/^passed\t//p' "$scratch/new")
  export SIGNAL_RUN="${id}/attempts/${attempt}"
  if [ -n "$red" ]; then
    rc=0
    "$scripts/main-failure-body.sh" "$id" "$attempt" >"$scratch/run" || rc=$?
    case "$rc" in
      0) ;;
      # Cancelled with no failed job: a suite that did not run all the same.
      3) printf '\n%s\n' "\`CI\` ended \`${conclusion}\` before any job failed ([run ${id}, attempt ${attempt}](${url}/attempts/${attempt}))." >"$scratch/run" ;;
      *) failed=1; continue ;;
    esac
    suites=$(sed -nE 's/^CI: (conformance|k8s-smoke|e2e|quickstart|workspace-quota|compose-scenes|otel-ingest|web-e2e|web-snapshots|test-ops)(-levels)?( .*)?$/\1/p' <<<"$red" | sort -u)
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
    tr '\n' '\0' <<<"$red" | xargs -0 "$scripts/upsert-ci-issue.sh" failed "$label" "CI: a daily suite failed on main" "$scratch/body" || failed=1
  fi
  [ -z "$green" ] || tr '\n' '\0' <<<"$green" | xargs -0 "$scripts/upsert-ci-issue.sh" passed "$label" || failed=1
done < <(sort -rn <<<"$runs")
exit "$failed"
