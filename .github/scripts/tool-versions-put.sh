#!/usr/bin/env bash
# Puts a list on the data branch beside the others it holds:
# `tool-versions-put.sh <file> <over>`, where <over> is the blob the list was
# made over (tool-versions-published.sh), empty for the first. Fails when the
# branch holds another one by now. A list that is the same adds no commit.
# env: GH_TOKEN with contents:write, MESSAGE
set -euo pipefail

file="$1" over="$2"
repo="repos/${GITHUB_REPOSITORY}/git"
branch=tool-version-data
said="$(mktemp)"
trap 'rm -f "$said"' EXIT

# Once more when another list was put there in between.
for pause in 5 15 0; do
  held="" base=""
  if head="$(gh api "$repo/ref/heads/$branch" --jq .object.sha 2>"$said")"; then
    held="$(gh api "$repo/trees/$head" --jq ".tree[] | select(.path == \"$file\") | .sha")"
    base="$(gh api "$repo/commits/$head" --jq .tree.sha)"
  elif grep -q 'HTTP 404' "$said"; then
    head=""
  else
    cat "$said" >&2
    exit 1
  fi
  if [ "$held" != "$over" ]; then
    echo "::error::the branch does not hold the list this one was made over"
    exit 1
  fi
  blob="$(base64 <"$file" | tr -d '\n' | jq -Rs '{encoding: "base64", content: .}' \
    | gh api "$repo/blobs" --input - --jq .sha)"
  if [ "$blob" = "$held" ]; then
    echo "nothing new"
    exit 0
  fi
  tree="$(jq -n --arg path "$file" --arg sha "$blob" --arg base "$base" \
    '{tree: [{path: $path, mode: "100644", type: "blob", sha: $sha}]}
      + if $base == "" then {} else {base_tree: $base} end' \
    | gh api "$repo/trees" --input - --jq .sha)"
  new="$(jq -n --arg message "$MESSAGE" --arg tree "$tree" --arg head "$head" \
    '{message: $message, tree: $tree, parents: [$head | select(. != "")]}' \
    | gh api "$repo/commits" --input - --jq .sha)"
  # Never forced: a branch that moved meanwhile refuses it.
  if [ -n "$head" ]; then
    gh api -X PATCH "$repo/refs/heads/$branch" -f sha="$new" --silent && exit 0
  else
    gh api "$repo/refs" -f ref="refs/heads/$branch" -f sha="$new" --silent && exit 0
  fi
  sleep "$pause"
done
exit 1
