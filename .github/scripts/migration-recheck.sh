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
# this waits for the run to end and then runs the job again. Where GitHub
# refuses the rerun (a run past 30 days), the head gets a pending `check`
# status instead, which only a new push clears. It never writes a success.
#
# env: GH_REPO, GH_TOKEN, RUN_URL
#      RECHECK_POLL_SECONDS (default 30), RECHECK_DEADLINE_SECONDS (default 3600)
set -euo pipefail

repo=repos/${GH_REPO:?}
deadline=$((SECONDS + ${RECHECK_DEADLINE_SECONDS:-3600}))

block() {
  local pr=$1 sha=$2 why=$3
  gh api -X POST "$repo/statuses/$sha" -f state=pending -f context=check \
    -f description='main을 merge하세요: main에 migration이 들어와 다시 확인해야 합니다' \
    -f target_url="${RUN_URL:?}" >/dev/null
  echo "#$pr: $why, so its head waits for main to be merged into it"
}

# 0 when there is nothing left to do for the pull request, 75 to come back.
recheck() {
  local pr=$1 pull sha added run job
  pull=$(gh api "$repo/pulls/$pr" --jq '"\(.state) \(.base.ref) \(.head.sha)"')
  sha=${pull##* }
  if [ "$pull" != "open main $sha" ]; then
    echo "#$pr: not an open pull request into main"
    return 0
  fi
  added=$(gh api --paginate "$repo/pulls/$pr/files?per_page=100" \
    --jq '.[] | select(.status == "added") | .filename | select(test("^packages/db/migrations/.*\\.sql$"))')
  if [ -z "$added" ]; then
    echo "#$pr: adds no migration"
    return 0
  fi
  run=$(gh api "$repo/actions/workflows/ci.yml/runs?event=pull_request&head_sha=$sha&per_page=1" \
    --jq '.workflow_runs[0] | select(.) | "\(.id) \(.status)"')
  if [ -z "$run" ]; then
    echo "#$pr: CI has not run on $sha, so nothing lets it merge"
    return 0
  fi
  [ "${run#* }" = completed ] || return 75
  job=$(gh api --paginate "$repo/actions/runs/${run% *}/jobs?per_page=100" \
    --jq '.jobs[] | select(.name == "migration-order") | .id')
  if [ -z "$job" ]; then
    block "$pr" "$sha" "its CI run has no migration-order job"
  elif gh api -X POST "$repo/actions/jobs/$job/rerun" >/dev/null; then
    echo "#$pr: migration-order runs again on $sha"
  else
    block "$pr" "$sha" "GitHub refused to run the job again"
  fi
}

if [ -n "${1:-}" ]; then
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
