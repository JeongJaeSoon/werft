#!/usr/bin/env bash
# Turns the image records main published of a commit, as its rehearsal used
# them, into the staged records of a release:
# `release-stage.sh <rehearsed records> <release unverified dir> <out dir>`
# with RELEASE_REF=refs/tags/vX and RELEASE_BASE, that commit.
#
# The release carries the digests main already built, smoked, scanned and
# rehearsed, so what was tested is what ships. Only what a release must say
# differently changes: `ref` becomes the tag ref (release-manifest.ts requires
# an image to be published from the ref it releases), the original ref is kept
# as `buildRef`, and `unverifiedSources` is the strict list the rehearsal made,
# not the lenient one main allows. What main says of its own tags goes. A digest
# keeps its bytes, so its version label (`version`, which publish-main read back
# from it) stays the commit it was built of.
set -euo pipefail

records="$1"
unverified="$2"
out="$3"
release_ref="${RELEASE_REF:?}"
base="${RELEASE_BASE:?}"
case "$release_ref" in refs/tags/v*) ;; *)
  echo "::error::RELEASE_REF must be a refs/tags/v* ref, not ${release_ref}" >&2
  exit 1
  ;;
esac

test "$(ls "$records"/*.json | wc -l)" -eq 3
mkdir -p "$out"
for app in control-host worker egress-proxy; do
  for file in "${records}/${app}.json" "${unverified}/${app}.json"; do
    if [ ! -s "$file" ]; then
      echo "::error::${file} is missing" >&2
      exit 1
    fi
  done
  # Of a main push, not of a tag: a record that already names a tag is not ours.
  jq -e --arg base "$base" '.ref == "refs/heads/main" and .promoted == true
      and .commit == $base and .version == $base
      and (.digest | test("^sha256:[0-9a-f]{64}$"))' "${records}/${app}.json" >/dev/null \
    || { echo "::error::${app} is not the image main published of ${base}" >&2; exit 1; }
  jq --arg ref "$release_ref" --slurpfile unverified "${unverified}/${app}.json" \
    'del(.promoted, .tags) | .buildRef = .ref | .ref = $ref | .unverifiedSources = $unverified[0]' \
    "${records}/${app}.json" >"${out}/${app}.json"
done
