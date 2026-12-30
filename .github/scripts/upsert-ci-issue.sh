#!/usr/bin/env bash
# Keeps one GitHub issue per CI signal: open while a check of it fails on main,
# closed once every check in it has passed again, reopened by the next failure.
#
# The issue's body holds the latest report and, under it, a table of the
# signal's checks: how often each failed, the first and the latest failure, and
# the run that passed it since. A repeat changes that table and adds no comment.
# A check that joins an open issue does get one, because an edit tells nobody.
# The table is drawn from the JSON in the comment above it.
#
# Only runs of main (or of a release tag, install-rehearsal.yml) count. A run of
# a branch is watched by whoever started it: nothing is written for it.
#
# Runs are told apart by id and attempt, which only grow: a run no newer than
# what a check already has is old news and changes nothing. So the same run may
# be reported again, and an old run that passes late clears no newer failure.
#
# The issue is found by label through the REST list endpoint, not by a title
# search: search results are indexed with a delay. Two runs that fail at the
# same moment can still both create one. Whichever is not the oldest open one
# is closed as a duplicate and its report goes to the oldest. There is no lock:
# of two edits of one issue in the same second the later one stands.
#
# usage: upsert-ci-issue.sh <result> [--by-title] <label> <title> <body-file> [<check>...]
#        upsert-ci-issue.sh passed <label> [<check>...]
#   <result>    a job's result: `success` is a pass, anything else a failure
#   <check>     what failed or passed; by default the title, and for `passed`
#               every check of the signal
#   --by-title  the title names the thing (a commit), so each title has an
#               issue of its own and a closed one is never reopened: closing it
#               means "seen, not coming back"
# env:   GH_REPO (owner/name), GH_TOKEN with issues:write
#        SIGNAL_RUN  <run id>/attempts/<n> that failed or passed, when it is
#                    not the run this script is in

set -euo pipefail

usage() {
  sed -n 's/^# \{0,1\}//; /^usage:/,/<check>\.\.\.\]$/p' "$0" >&2
  exit 2
}

case "${GITHUB_REF:-refs/heads/main}" in
  refs/heads/main | refs/tags/v*) ;;
  *)
    echo "not a run of main (${GITHUB_REF}): no issue is touched"
    exit 0
    ;;
esac

again=("$@")
result=${1:-}
shift || usage
by_title=false
title=""
body=""
if [ "$result" = passed ]; then
  [ "$#" -ge 1 ] || usage
  label=$1
  shift
else
  if [ "${1:-}" = "--by-title" ]; then
    by_title=true
    shift
  fi
  [ "$#" -ge 3 ] || usage
  label=$1 title=$2 body=$3
  shift 3
  [ -r "$body" ] || {
    echo "body file not readable: $body" >&2
    exit 2
  }
  [ "$#" -gt 0 ] || set -- "$title"
  [ "$result" != success ] || result=passed
fi
checks=$(jq -nc '$ARGS.positional' --args -- "$@")
: "${GH_REPO:?GH_REPO must name the repository as owner/name}"
run=${SIGNAL_RUN:-${GITHUB_RUN_ID:?}/attempts/${GITHUB_RUN_ATTEMPT:?}}

# `gh issue list --label` fails on a label the repository does not have yet,
# so make sure it exists. --force turns a second create into a no-op update.
gh label create "$label" --force --color D93F0B \
  --description "Kept by CI: open while a check of it fails on main" >/dev/null

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

# `--limit` is a ceiling on issues fetched, not a page size. 1000 is far above
# any plausible count, and a lookup that fell short would let a duplicate through.
list() {
  gh issue list --repo "$GH_REPO" --label "$label" --state all \
    --limit 1000 --json number,title,state,body >"$scratch/issues"
}

# judge <filter> [jq option...]: the filter over the listed issues, with the
# state of each issue's checks at hand.
judge() {
  local filter=$1
  shift
  jq --arg run "$run" --arg title "$title" --argjson checks "$checks" --argjson by_title "$by_title" "$@" '
    def at: split("/attempts/") | map(tonumber);
    def newer_than($entry): ($run | at) > (($entry.passed // $entry.last) | at);
    def kept: (.body // "") | (capture("<!-- ci-signals (?<json>.*) -->").json | fromjson)? // null;
    def failing: map_values(select(.passed == null));
    def mine: sort_by(.number)[] | select(($by_title | not) or .title == $title);
    '"$filter" "$scratch/issues"
}

# write_body <text-file> <state>: the issue body, into $scratch/body.
write_body() {
  {
    cat "$1"
    echo
    echo "<!-- ci-signals $2 -->"
    jq -r --arg runs "https://github.com/${GH_REPO}/actions/runs" '
      def link: "[\(split("/")[0])](\($runs)/\(.))";
      "| Check | Now | Failures | First | Latest |", "| --- | --- | --- | --- | --- |",
      (to_entries[] | "| \(.key) | \(if .value.passed then "passed in \(.value.passed | link)" else "**failing**" end) | \(.value.count) | \(.value.first | link) | \(.value.last | link) |")' <<<"$2"
    echo
    echo "CI keeps this issue: it closes once every check above has passed on main, and the next failure reopens it."
  } >"$scratch/body"
}

if [ "$result" = passed ]; then
  list
  judge '.[] | select(.state == "OPEN") | kept as $was | select($was)
    | ($was | with_entries(
        if (.value.passed == null) and ($checks == [] or (.key | IN($checks[]))) and (.value as $entry | newer_than($entry))
        then .value.passed = $run else . end)) as $now
    | select($now != $was)
    | {number, now: $now, done: ($now | failing == {}), text: (.body | split("\n<!-- ci-signals ")[0])}' -c \
    >"$scratch/changed"
  while read -r issue; do
    number=$(jq .number <<<"$issue")
    jq -j .text <<<"$issue" >"$scratch/text"
    write_body "$scratch/text" "$(jq -c .now <<<"$issue")"
    gh issue edit "$number" --repo "$GH_REPO" --body-file "$scratch/body" >/dev/null
    if [ "$(jq .done <<<"$issue")" = true ]; then
      gh issue close "$number" --repo "$GH_REPO" \
        --comment "Passed on main: https://github.com/${GH_REPO}/actions/runs/${run}" >/dev/null
      echo "closed #${number}"
    else
      echo "updated #${number}"
    fi
  done <"$scratch/changed"
  exit 0
fi

list
# The oldest open issue, or else the oldest closed one this script kept: a
# duplicate it closed is younger. Checks a person closed as failing are dropped.
judge '[mine | select(.state == "OPEN")][0] // [mine | select($by_title or kept)][0] // {state: "NONE"}
  | (kept // {}) as $was
  | (if .state == "OPEN" then $was else $was | with_entries(select(.value.passed or (.key | IN($checks[])))) end) as $base
  | (reduce $checks[] as $check ($base;
      if .[$check] and (.[$check] as $entry | newer_than($entry) | not) then .
      else .[$check] = {count: ((.[$check].count // 0) + 1), first: (.[$check].first // $run), last: $run} end)) as $now
  | {number, state, now: $now, same: ($now == $base),
     joined: (if $was == {} then [] else ($now | failing | keys) - ($was | failing | keys) end)}' -c >"$scratch/found"
number=$(jq .number "$scratch/found")
state=$(jq -r .state "$scratch/found")
if [ "$by_title" = true ] && [ "$state" = CLOSED ]; then
  echo "acknowledged #${number}"
  exit 0
fi
if [ "$(jq .same "$scratch/found")" = true ]; then
  echo "nothing new for #${number}"
  exit 0
fi
write_body "$body" "$(jq -c .now "$scratch/found")"

case "$state" in
  OPEN)
    gh issue edit "$number" --repo "$GH_REPO" --body-file "$scratch/body" >/dev/null
    joined=$(jq -r '.joined | join(", ")' "$scratch/found")
    [ -z "$joined" ] || gh issue comment "$number" --repo "$GH_REPO" \
      --body "Now failing on main as well: ${joined}. https://github.com/${GH_REPO}/actions/runs/${run}" >/dev/null
    echo "updated #${number}"
    ;;
  CLOSED)
    gh issue edit "$number" --repo "$GH_REPO" --body-file "$scratch/body" >/dev/null
    gh issue reopen "$number" --repo "$GH_REPO" >/dev/null
    echo "reopened #${number}"
    ;;
  NONE)
    url=$(gh issue create --repo "$GH_REPO" --label "$label" --title "$title" --body-file "$scratch/body")
    created=${url##*/}
    list
    oldest=$(judge '[mine | select(.state == "OPEN") | .number][0] // empty')
    if [ -n "$oldest" ] && [ "$oldest" != "$created" ]; then
      gh issue close "$created" --repo "$GH_REPO" \
        --comment "Duplicate of #${oldest}: two runs reported at the same time." >/dev/null
      echo "closed duplicate #${created}"
      exec "$0" "${again[@]}"
    fi
    echo "created ${url}"
    ;;
esac
