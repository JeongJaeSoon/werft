#!/usr/bin/env bash
# Puts a list published last on the data branch at
# `tool-versions-published.sh <out> [<file>]`, the list of tool versions when
# no file is named, and says the blob it is: what tool-versions-put.sh is told
# a new one was made over. Without the branch it writes and says nothing; only
# that is a first list, or a file of another name that the branch does not
# hold yet. A list that is there and cannot be had is a failure: one made
# without it would not be held against it.
# env: GH_TOKEN
set -euo pipefail

out="$1"
branch=tool-version-data
file="${2:-tool-versions-v1.gz}"
said="$(mktemp)"
trap 'rm -f "$said"' EXIT
rm -f "$out"
if ! head="$(gh api "repos/${GITHUB_REPOSITORY}/git/ref/heads/${branch}" --jq .object.sha 2>"$said")"; then
  if grep -q 'HTTP 404' "$said"; then exit 0; fi
  cat "$said" >&2
  exit 1
fi
blob="$(gh api "repos/${GITHUB_REPOSITORY}/git/trees/${head}" --jq ".tree[] | select(.path == \"${file}\") | .sha")"
if [ -z "$blob" ]; then
  [ "$file" != tool-versions-v1.gz ] || {
    echo "the branch does not hold ${file}" >&2
    exit 1
  }
  exit 0
fi
# By the commit and not the branch, whose copies can be out of date.
curl -fsSL --retry 3 --max-time 120 -o "$out" \
  "https://raw.githubusercontent.com/${GITHUB_REPOSITORY}/${head}/${file}"
echo "$blob"
