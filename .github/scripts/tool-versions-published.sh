#!/usr/bin/env bash
# Puts the list of tool versions published last at `tool-versions-published.sh
# <out>` and says the commit it is of. Without the branch it writes and says
# nothing; only that is a first list. A list that is there and cannot be had
# is a failure: one made without it would not be held against it.
# env: GH_TOKEN
set -euo pipefail

out="$1"
branch=tool-version-data
file=tool-versions-v1.gz
said="$(mktemp)"
trap 'rm -f "$said"' EXIT
rm -f "$out"
if ! head="$(gh api "repos/${GITHUB_REPOSITORY}/git/ref/heads/${branch}" --jq .object.sha 2>"$said")"; then
  if grep -q 'HTTP 404' "$said"; then exit 0; fi
  cat "$said" >&2
  exit 1
fi
# By the commit and not the branch, whose copies can be out of date.
curl -fsSL --retry 3 --max-time 120 -o "$out" \
  "https://raw.githubusercontent.com/${GITHUB_REPOSITORY}/${head}/${file}"
echo "$head"
