#!/usr/bin/env bash
# Prints the issue body for one attempt of a push run on main that did not
# pass: the run, its commit, the pull request the commit came from and the
# jobs that failed.
#
# The attempt is the one whose completion is being reported. A rerun keeps the
# run id, so the run read by id alone may already be a later attempt, green or
# still going. The pull request and the job list are pointers for whoever reads
# the issue: a lookup that fails is said in the body instead of losing the
# report.
#
# A cancelled attempt failed only if one of its jobs did before the
# cancellation (a person cancelled the run, or a job timed out); the gates that
# fail because of it do not count, a job that timed out does. With no such job it prints nothing and exits 3: nothing to report.
#
# usage: main-failure-body.sh <run-id> <attempt>
# env:   GH_REPO (owner/name), GH_TOKEN with actions:read, checks:read and
#        pull-requests:read; GH_RETRY_DELAY (seconds before asking a failed
#        annotation lookup again, default 5)

set -euo pipefail

usage="usage: main-failure-body.sh <run-id> <attempt>"
run_id=${1:?$usage}
attempt=${2:?$usage}
: "${GH_REPO:?GH_REPO must name the repository as owner/name}"

# One value a line: an empty one stays in its place. The URL is the run's;
# with /attempts/<n> it opens this attempt, not the latest.
{
  read -r name
  read -r conclusion
  read -r sha
  read -r url
} < <(
  gh api "repos/${GH_REPO}/actions/runs/${run_id}/attempts/${attempt}" \
    --jq '.name, .conclusion, .head_sha, .html_url'
)

# A row per job: conclusion, started_at, completed_at, name, html_url, id.
if rows=$(gh api "repos/${GH_REPO}/actions/runs/${run_id}/attempts/${attempt}/jobs?per_page=100" \
  --paginate \
  --jq '.jobs[] | [.conclusion, .started_at, .completed_at, .name, .html_url, .id] | @tsv'); then
  # ci.yml's gates run `always()` and fail once a job they need is cancelled.
  # In a cancelled attempt a failure counts only from a job that started
  # before the first cancelled job ended; a gate that failed on its own
  # verdict before the cancellation still does.
  cut=
  if [ "$conclusion" = cancelled ]; then
    # A job timeout ends `cancelled` too; only its check run's annotation
    # tells. It is a failure, not the cancellation, and one whose annotations
    # cannot be read counts as one, named as such. A run has one lookup per
    # cancelled job (18 on average), so a failed one is asked once more.
    timeouts=
    unread=
    while IFS= read -r id; do
      for try in 1 2; do
        hit=$(gh api "repos/${GH_REPO}/check-runs/${id}/annotations?per_page=100" --paginate \
          --jq '.[] | select(.message | test("exceeded the maximum execution time")) | "timeout"') && break
        hit=unread
        [ "$try" = 2 ] || sleep "${GH_RETRY_DELAY:-5}"
      done
      [ "$hit" != unread ] || unread+=" ${id}"
      [ -z "$hit" ] || timeouts+=" ${id}"
    done < <(awk -F '\t' '$1 == "cancelled" { print $6 }' <<<"$rows")
    rows=$(awk -F '\t' -v OFS='\t' -v ids="$timeouts" -v lost="$unread" '
      BEGIN {
        n = split(ids, list, " "); for (i = 1; i <= n; i++) timeout[list[i]] = 1
        n = split(lost, list, " "); for (i = 1; i <= n; i++) unread[list[i]] = 1
      }
      $1 == "cancelled" && ($6 in timeout) { $1 = "timed_out" }
      $6 in unread { $7 = "annotation could not be read" }
      { print }
    ' <<<"$rows")
    cut=$(awk -F '\t' '$1 == "cancelled" && (cut == "" || $3 < cut) { cut = $3 } END { print cut }' <<<"$rows")
  fi
  jobs=$(awk -F '\t' -v cut="$cut" '
    ($1 == "failure" || $1 == "timed_out") && (cut == "" || $2 < cut) {
      printf "- [%s](%s)%s\n", $4, $5, ($7 == "" ? "" : ": " $7)
    }
  ' <<<"$rows")
else
  jobs="- could not be read"
fi
if [ "$conclusion" = cancelled ] && [ -z "$jobs" ]; then
  exit 3
fi

pulls=$(gh api "repos/${GH_REPO}/commits/${sha}/pulls" \
  --jq '[.[] | "#\(.number)"] | join(", ")') || pulls="could not be read"

echo "<!-- ci-main-failure -->"
echo "\`${name}\` ended \`${conclusion}\` on main @ \`${sha}\` ([run ${run_id}, attempt ${attempt}](${url}/attempts/${attempt}))."
echo
echo "Pull request of the commit: ${pulls:-none found}"
if [ "$name" = "Main rehearsal" ]; then
  # A rehearsal takes in what was merged while the one before it ran.
  good=""
  for run in $(gh api "repos/${GH_REPO}/actions/workflows/main-rehearsal.yml/runs?branch=main&status=success&per_page=20" \
    --jq '.workflow_runs[] | "\(.id)/\(.head_sha)"' || true); do
    [ "$(gh api "repos/${GH_REPO}/actions/runs/${run%/*}/jobs?per_page=100" --paginate \
      --jq '.jobs[] | select(.name == "passed") | .conclusion' || true)" = success ] || continue
    good=${run#*/}
    break
  done
  echo
  if [ -n "$good" ]; then
    echo "Merged since the last rehearsal that passed: [${good:0:12}...${sha:0:12}](https://github.com/${GH_REPO}/compare/${good}...${sha})"
  else
    echo "No earlier rehearsal that passed was found."
  fi
  echo "What to do: [docs/ci/main-rehearsal.md](https://github.com/${GH_REPO}/blob/main/docs/ci/main-rehearsal.md)"
fi
echo
echo "Failed jobs:"
echo "${jobs:-- none listed; the run failed before or outside its jobs}"
echo
echo "Nothing is reverted."
