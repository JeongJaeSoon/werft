#!/usr/bin/env bash
# The earlier build a release's worker image resumes, from the resume test of
# worker-compat.yml (tests/compat/run.sh stages 5 and 6):
#
#   restorable-runtimes.sh record <compat out dir> <old release> <outcome>
#       prints the record of one run: the old image's build when the test
#       passed and the build is not the new image's own, and otherwise why
#       none is listed
#   restorable-runtimes.sh record-no-release
#       prints the record of a release with none before it
#   restorable-runtimes.sh merge <records dir> <staged dir>
#       puts the records' builds into the staged worker's runtime as
#       `restorableRuntimes`
#   restorable-runtimes.sh check <records dir> <published dir> <chart dir> <manifest>
#       fails unless the worker's record, the chart and the release manifest
#       each list exactly the records' builds
#   restorable-runtimes.sh note <records dir>
#       prints the release note line for an old release left out, nothing
#       otherwise
#
# A record names builds, or says why it names none: `dropped`, the test did
# not pass, or `none`, there is nothing to name. Only a build whose test
# passed is ever listed: a failure drops it and the release goes on, its
# sessions from that release stopping as before. No record, or one that says
# neither, is not a reason to list none: every command that reads them fails.
set -euo pipefail

# Every record under <dir> as one array. actions/download-artifact puts one
# matching artifact straight into its path and several into a folder each, so
# the depth says nothing.
records() {
  local dir="$1" count
  count="$(find "$dir" -type f -name restorable-runtimes.json | wc -l)" || count=0
  if [ "$count" -eq 0 ]; then
    echo "::error::no resume record under ${dir}: the release cannot say which earlier builds it resumes. Re-run the resume job of worker-compat.yml in the run that lacks it" >&2
    return 1
  fi
  # An empty file adds no value, so the count is part of what is checked.
  find "$dir" -type f -name restorable-runtimes.json -exec cat {} + |
    jq -cse --argjson count "$count" '
      def text: type == "string" and . != "";
      if length == $count and all(.[];
        (.restorableRuntimes | type == "array")
        and all(.restorableRuntimes[]; (.sdkVersion | text) and (.cliVersion | text))
        and ([.restorableRuntimes != [], .dropped != null, .none != null]
          | map(select(.)) | length == 1))
      then . else error("a record names no build and no reason") end' ||
    { echo "::error::a resume record under ${dir} cannot be read" >&2; return 1; }
}

# The builds the records name for a worker of this runtime: never its own,
# which the runtime refuses.
named() {
  jq -cS --argjson own "$2" '
    [.[].restorableRuntimes[] | {sdkVersion, cliVersion}
      | select(. != ($own | {sdkVersion, cliVersion}))] | unique' <<<"$1"
}

case "${1:-}" in
  record)
    out="$2" old="$3" outcome="$4"
    builds="${out}/builds.json"
    stage="$(cat "${out}/stage" 2>/dev/null || echo 0)"
    if [ "$outcome" = success ]; then
      if [ ! -s "$builds" ]; then
        echo "::error::the resume test passed and left no ${builds}" >&2
        exit 1
      fi
      jq --arg old "$old" '
        (if .old.engine != .new.engine then "\($old) runs another engine"
          elif [.old.sdkVersion, .old.cliVersion] == [.new.sdkVersion, .new.cliVersion]
          then "\($old) runs the same build"
          else null end) as $none
        | {
          release: $old,
          restorableRuntimes: (
            if $none == null
            then [{sdkVersion: .old.sdkVersion, cliVersion: .old.cliVersion}]
            else [] end),
          dropped: null,
          none: $none
        }' "$builds"
    else
      jq -n --arg old "$old" --arg stage "$stage" --arg outcome "$outcome" '{
          release: $old,
          restorableRuntimes: [],
          dropped: {
            reason: "the resume test ended \($outcome) in stage \($stage) of tests/compat/run.sh; its logs are the worker-compat-resume artifact"
          },
          none: null
        }'
    fi
    ;;
  record-no-release)
    jq -n '{release: null, restorableRuntimes: [], dropped: null, none: "no release before this one"}'
    ;;
  merge)
    worker="$3/worker.json"
    found="$(records "$2")"
    builds="$(named "$found" "$(jq -ce .runtime "$worker")")"
    if [ "$builds" = "[]" ]; then
      echo "the release names no earlier build: $(jq -r '[.[] | .none // .dropped.reason] | join("; ")' <<<"$found")"
      exit 0
    fi
    jq --argjson builds "$builds" '.runtime.restorableRuntimes = $builds' "$worker" >"${worker}.new"
    mv "${worker}.new" "$worker"
    echo "the release resumes ${builds}"
    ;;
  check)
    published="$3" charts="$4" manifest="$5"
    found="$(records "$2")"
    worker="$(jq -ce .runtime "${published}/worker.json")"
    chart="$(tar -xzOf "${charts}"/werft-*.tgz werft/files/release-images.json | jq -ce '.[0].runtime')"
    released="$(jq -ce .workerRuntime "$manifest")"
    builds="$(named "$found" "$worker")"
    wrong=0
    compare() {
      local listed
      listed="$(jq -cS '.restorableRuntimes // [] | unique' <<<"$2")"
      [ "$listed" = "$builds" ] && return
      echo "::error::the resume test names ${builds}, and $1 lists ${listed}" >&2
      wrong=1
    }
    compare worker.json "$worker"
    compare "the chart" "$chart"
    compare "the release manifest" "$released"
    [ "$wrong" -eq 0 ]
    echo "worker.json, the chart and the release manifest list ${builds}"
    ;;
  note)
    found="$(records "$2")"
    jq -r '.[] | select(.dropped != null)
      | "\(.release)에서 연 세션은 이 판에서 이어 가지 못하고 멈춥니다."' <<<"$found"
    ;;
  *)
    echo "usage: restorable-runtimes.sh record <out dir> <old release> <outcome> | record-no-release | merge <records dir> <staged dir> | check <records dir> <published dir> <chart dir> <manifest> | note <records dir>" >&2
    exit 2
    ;;
esac
