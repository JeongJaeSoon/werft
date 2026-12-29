#!/usr/bin/env bash
# Runs the `migration-order` job of ci.yml again on open pull requests into
# main that add a migration, after main got one. The rerun takes `check` with
# it: its earlier result is gone at once, so the pull request cannot merge
# until the job has passed against the main of now.
#
#   migration-recheck.sh [<pull request number>]
#
# Without a number it takes every open pull request. A run still going cannot
# be started again: `check` in it refuses a main that moved after the job, and
# this waits for the run to end and then runs the job again. Where the pull
# request conflicts with main, so that the job could only fail, or GitHub
# refuses the rerun (a run past 30 days), the head gets a pending `check`
# status instead, which only a new push clears: a conflict that a later commit
# to main undoes leaves no earlier `check` to merge on. It never writes a
# success.
#
#   migration-recheck.sh --ready <pull request number>
#
# For whoever merges, before they do; it only reads. The rerun starts minutes
# after main moved, and until then the earlier `check` is still green. Exits 0
# when the pull request adds no migration, or its migration-order began after
# main's last one came in and passed, and `check` with it.
#
# env: GH_REPO (default the checkout's), GH_TOKEN, RUN_URL
#      RECHECK_POLL_SECONDS (default 30), RECHECK_DEADLINE_SECONDS (default 3600)
set -euo pipefail

repo="repos/${GH_REPO:-"{owner}/{repo}"}"
deadline=$((SECONDS + ${RECHECK_DEADLINE_SECONDS:-3600}))
asked=0

block() {
  local pr=$1 sha=$2 why=$3
  gh api -X POST "$repo/statuses/$sha" -f state=pending -f context=check \
    -f description='main을 merge하세요: main에 migration이 들어와 다시 확인해야 합니다' \
    -f target_url="${RUN_URL:?}" >/dev/null
  echo "#$pr: $why, so its head waits for main to be merged into it"
}

# 0 when there is nothing left to do for the pull request, 75 to come back.
recheck() {
  local pr=$1 pull sha added run job since passed mergeable refusal
  pull=$(gh api "$repo/pulls/$pr" --jq '"\(.state) \(.base.ref) \(.head.sha)"')
  sha=${pull##* }
  if [ "$pull" != "open main $sha" ]; then
    echo "#$pr: not an open pull request into main"
    return "$asked"
  fi
  # GitHub calls a new file that is like a deleted one renamed.
  added=$(gh api --paginate "$repo/pulls/$pr/files?per_page=100" \
    --jq '.[] | select(.status | IN("added", "renamed", "copied")) | .filename | select(test("^packages/db/migrations/.*\\.sql$"))')
  if [ -z "$added" ]; then
    echo "#$pr: adds no migration"
    return 0
  fi
  run=$(gh api "$repo/actions/workflows/ci.yml/runs?event=pull_request&head_sha=$sha&per_page=1" \
    --jq '.workflow_runs[0] | select(.) | "\(.id) \(.status)"')
  if [ -z "$run" ]; then
    echo "#$pr: CI has not run on $sha, so nothing lets it merge"
    return "$asked"
  fi
  if [ "$asked" = 1 ]; then
    since=$(gh api "$repo/commits?sha=main&path=packages/db/migrations&per_page=1" --jq '.[0].commit.committer.date')
    passed=$(gh api --paginate "$repo/actions/runs/${run% *}/jobs?per_page=100" \
      --jq ".jobs[] | select(.conclusion == \"success\") | select(.name == \"check\" or (.name == \"migration-order\" and .started_at > \"${since:?}\")) | .name")
    if [ "$(sort -u <<<"$passed" | xargs)" = "check migration-order" ]; then
      echo "#$pr: tested with main's last migration ($since); it may be merged"
      return 0
    fi
    echo "#$pr: not tested with main's last migration ($since), or not passed; run: gh workflow run migration-recheck.yml -f pr=$pr"
    return 1
  fi
  # Read apart from the first answer, which has GitHub work it out against the
  # main of now: until then it is null.
  mergeable=$(gh api "$repo/pulls/$pr" --jq .mergeable)
  if [ "$mergeable" = false ]; then
    block "$pr" "$sha" "it conflicts with main"
    return 0
  fi
  [ "$mergeable" = true ] && [ "${run#* }" = completed ] || return 75
  job=$(gh api --paginate "$repo/actions/runs/${run% *}/jobs?per_page=100" \
    --jq '.jobs[] | select(.name == "migration-order") | .id')
  if [ -z "$job" ]; then
    block "$pr" "$sha" "its CI run has no migration-order job"
  elif refusal=$(gh api -X POST "$repo/actions/jobs/$job/rerun" 2>&1 >/dev/null); then
    echo "#$pr: migration-order runs again on $sha"
  elif [[ "$refusal" == *"already running"* ]]; then
    # Another run of this script, by hand or for a push, was first.
    return 75
  else
    echo "$refusal"
    block "$pr" "$sha" "GitHub refused to run the job again"
  fi
}

if [ "${1:-}" = --ready ]; then
  [[ "${2:-}" =~ ^[0-9]+$ ]] || { echo "::error::not a pull request number: ${2:-}"; exit 2; }
  asked=1
  recheck "$2"
  exit
elif [ -n "${1:-}" ]; then
  [[ "$1" =~ ^[0-9]+$ ]] || { echo "::error::not a pull request number: $1"; exit 2; }
  waiting=("$1")
else
  open=$(gh api --paginate "$repo/pulls?state=open&base=main&per_page=100" --jq '.[].number')
  read -r -d '' -a waiting <<<"$open" || true
fi

failed=0
while [ "${#waiting[@]}" -gt 0 ]; do
  later=()
  for pr in "${waiting[@]}"; do
    # A subshell with errexit of its own: one pull request that cannot be read
    # must not keep the others from being run again. Not in an `if` or `||`,
    # which would switch errexit off inside it.
    set +e
    (
      set -e
      recheck "$pr"
    )
    status=$?
    set -e
    case "$status" in
      0) ;;
      75) later+=("$pr") ;;
      *) echo "::error::#$pr could not be checked again"; failed=1 ;;
    esac
  done
  waiting=(${later[@]+"${later[@]}"})
  [ "${#waiting[@]}" -gt 0 ] || break
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::error::CI is still running on #${waiting[*]}; start this workflow for each once it ends"
    exit 1
  fi
  echo "Waiting for CI to end on: ${waiting[*]}"
  sleep "${RECHECK_POLL_SECONDS:-30}"
done
exit "$failed"
