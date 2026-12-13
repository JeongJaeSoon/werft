#!/usr/bin/env bash
# The earlier build a release's worker image resumes, from the resume test of
# worker-compat.yml (tests/compat/run.sh stages 5 and 6):
#
#   restorable-runtimes.sh record <compat out dir> <old release> <outcome>
#       prints the record of one run: the old image's build when the test
#       passed and the build is not the new image's own, and otherwise why
#       none is listed
#   restorable-runtimes.sh merge <record> <staged dir>
#       puts the record's builds into the staged worker's runtime as
#       `restorableRuntimes`; a missing record lists none
#   restorable-runtimes.sh note <record>
#       prints the release note line for an old release left out, nothing
#       otherwise or without a record
#
# Only a build whose test passed is ever listed: a failure drops it and the
# release goes on, its sessions from that release stopping as before.
set -euo pipefail

case "${1:-}" in
  record)
    out="$2" old="$3" outcome="$4"
    builds="${out}/builds.json"
    stage="$(cat "${out}/stage" 2>/dev/null || echo 0)"
    if [ "$outcome" = success ] && [ -s "$builds" ]; then
      jq --arg old "$old" '{
          release: $old,
          restorableRuntimes: (
            if .old.engine == .new.engine
              and [.old.sdkVersion, .old.cliVersion] != [.new.sdkVersion, .new.cliVersion]
            then [{sdkVersion: .old.sdkVersion, cliVersion: .old.cliVersion}]
            else [] end),
          dropped: null
        }' "$builds"
    else
      jq -n --arg old "$old" --arg stage "$stage" --arg outcome "$outcome" '{
          release: $old,
          restorableRuntimes: [],
          dropped: {
            reason: "the resume test ended \($outcome) in stage \($stage) of tests/compat/run.sh; its logs are the worker-compat-resume artifact"
          }
        }'
    fi
    ;;
  merge)
    record="$2" staged="$3"
    worker="${staged}/worker.json"
    test -s "$worker"
    [ -s "$record" ] || { echo "no resume record: the release names no earlier build"; exit 0; }
    builds="$(jq -c --slurpfile worker "$worker" '
        $worker[0].runtime as $own
        | [.restorableRuntimes[]
           | select([.sdkVersion, .cliVersion] != [$own.sdkVersion, $own.cliVersion])]' "$record")"
    if [ "$builds" = "[]" ]; then
      echo "the release names no earlier build"
      exit 0
    fi
    jq --argjson builds "$builds" '.runtime.restorableRuntimes = $builds' "$worker" >"${worker}.new"
    mv "${worker}.new" "$worker"
    echo "the release resumes ${builds}"
    ;;
  note)
    record="$2"
    [ -s "$record" ] || exit 0
    jq -r 'select(.dropped != null)
      | "Sessions opened on \(.release) cannot continue on this release and stop: its worker image did not pass the resume test."' "$record"
    ;;
  *)
    echo "usage: restorable-runtimes.sh record <out dir> <old release> <outcome> | merge <record> <staged dir> | note <record>" >&2
    exit 2
    ;;
esac
