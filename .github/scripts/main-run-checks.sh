#!/usr/bin/env bash
# Prints what each check of one finished attempt came to, for the issue that
# follows it (upsert-ci-issue.sh): `<passed|failed|cancelled><tab><check>`.
#
# A check is a job by its name, `<workflow>: <job>`. The shards of one job
# (`integration (db 2/4)`) are one check: their number changes, and it passed
# only if each did. So is a job that names the release before. A job that was skipped says nothing, unless the run reused
# a pull request's run of the same tree (ci-reuse.sh): what passed there passed.
# The workflow itself is a check too: it passed with its run, and failed when no
# job of the run tells why.
#
# usage: main-run-checks.sh <workflow> <conclusion> <run-id> <attempt>
# env:   GH_REPO (owner/name), GH_TOKEN with actions:read

set -euo pipefail

workflow=$1 conclusion=$2
api="repos/${GH_REPO:?}/actions/runs"
rows=$(gh api "$api/$3/attempts/$4/jobs?per_page=100" --paginate --jq '
  .jobs[] | [.conclusion, .name],
    (.steps[]? | select(.conclusion == "success") | .name
      | capture("^Reused https://github.com/.*/actions/runs/(?<id>[0-9]+)$") | ["reused", .id])
  | @tsv')
reused=$(sed -n $'s/^reused\t//p' <<<"$rows")
if [ -n "$reused" ]; then
  rows+=$'\n'$(gh api "$api/$reused/jobs?per_page=100" --paginate \
    --jq '.jobs[] | select(.conclusion == "success") | ["success", .name] | @tsv')
fi
awk -F '\t' -v workflow="$workflow" -v conclusion="$conclusion" '
  { sub(/ [0-9]+\/[0-9]+\)$/, ")", $2); sub(/v[0-9]+\.[0-9]+\.[0-9]+/, "<release>", $2) }
  $1 == "failure" || $1 == "timed_out" { result[$2] = "failed"; told = 1 }
  $1 == "cancelled" && result[$2] != "failed" { result[$2] = "cancelled"; told = 1 }
  $1 == "success" && !result[$2] { result[$2] = "passed" }
  END {
    for (job in result) if (result[job]) print result[job] "\t" workflow ": " job
    if (conclusion == "success") print "passed\t" workflow
    else if (!told) print "failed\t" workflow
  }' <<<"$rows" | sort
