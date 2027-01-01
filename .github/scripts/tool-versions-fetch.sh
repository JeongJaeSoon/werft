#!/usr/bin/env bash
# Puts the list of tool versions at the repository root for an image build
# (the Dockerfiles copy it when it is there): the published one, or one made
# from the same sources before there is any. Fails when it cannot be had.
# env: GH_TOKEN, to read releases and verify their attestations.
set -euo pipefail

file=tool-versions-v1.gz
head="$(.github/scripts/tool-versions-published.sh "$file")"
if [ -z "$head" ]; then
  echo "::warning::no list of tool versions is published yet; making one"
  # Few attestations: a build does not wait for hundreds of downloads.
  bun .github/scripts/tool-versions.ts --out "$file" --attested 20
fi
# Read whole here, so a broken file stops the build.
bun .github/scripts/tool-versions.ts --check "$file"
