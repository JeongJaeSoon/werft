#!/usr/bin/env bash
# Puts the list of tool versions at the repository root for an image build
# (the Dockerfiles copy it when it is there): the published one, or one made
# from the same sources when that cannot be had. Fails when neither can.
# env: GH_TOKEN, to read releases and verify their attestations.
set -euo pipefail

file=tool-versions-v1.gz
url="https://raw.githubusercontent.com/${GITHUB_REPOSITORY}/tool-version-data/${file}"
if ! curl -fsSL --retry 3 --max-time 120 -o "$file" "$url"; then
  echo "::warning::the published list of tool versions could not be fetched; making one"
  rm -f "$file"
  # Few attestations: a build does not wait for hundreds of downloads.
  bun .github/scripts/tool-versions.ts --out "$file" --attested 20
fi
# Read whole here, so a broken file stops the build.
bun .github/scripts/tool-versions.ts --check "$file"
