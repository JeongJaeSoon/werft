#!/usr/bin/env bash
# Puts the package advisory list at the repository root for an image build
# (the Dockerfiles copy it when it is there): the published one, or one made
# from the same sources when that cannot be had. Fails when neither can.
set -euo pipefail

file=package-advisories-v1.gz
url="https://github.com/${GITHUB_REPOSITORY}/releases/download/package-security-data/${file}"
if ! curl -fsSL --retry 3 --max-time 120 -o "$file" "$url"; then
  echo "::warning::the published package advisory list could not be fetched; making one"
  bun .github/scripts/package-advisories.ts --out "$file"
fi
# Read whole here, so a broken file stops the build.
bun .github/scripts/package-advisories.ts --check "$file"
