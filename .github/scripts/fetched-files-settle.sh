#!/usr/bin/env bash
# Makes the list anew from `plan.json` and the files in `seen`, over the list
# as it is on the branch now, which it names in `over` of GITHUB_OUTPUT.
# env: GH_TOKEN, FILE
set -euo pipefail

over="$(.github/scripts/tool-versions-published.sh previous.gz "$FILE")"
echo "over=$over" >>"$GITHUB_OUTPUT"
.github/scripts/package-advisories-fetch.sh
mkdir -p seen
args=(--out "$FILE" --advisories package-advisories-v1.gz --plan plan.json --seen seen)
if [ -f previous.gz ]; then args+=(--previous previous.gz); fi
bun .github/scripts/fetched-files.ts settle "${args[@]}" | tee -a "$GITHUB_STEP_SUMMARY"
