#!/usr/bin/env bash
# The org.opencontainers.image.version label of both platforms of the
# control-host and worker indexes index-main staged (staged-digests,
# <staged-dir>/<app>.json) is the commit they were built of. A release ships
# these digests as they are, so theirs says so too.
#
#   assert-release-labels.sh <staged-dir>
#
# Env: GITHUB_SHA.
set -euo pipefail

staged="${1:?usage: assert-release-labels.sh <staged-dir>}"
expected="${GITHUB_SHA:?}"

failed=0
for app in control-host worker; do
  file="${staged}/${app}.json"
  [ -f "$file" ] || {
    echo "::error::no staged index for ${app} (${file})"
    exit 1
  }
  image="$(jq -r .image "$file")"
  for arch in amd64 arm64; do
    digest="$(jq -r --arg arch "$arch" '.platforms[$arch].digest // ""' "$file")"
    [ -n "$digest" ] || {
      echo "::error::${app} staged no ${arch} digest"
      exit 1
    }
    label="$(skopeo inspect --config "docker://${image}@${digest}" |
      jq -r '.config.Labels["org.opencontainers.image.version"] // ""')"
    if [ "$label" = "$expected" ]; then
      echo "label ok: ${app} ${arch} ${image}@${digest} version ${label}"
    else
      echo "::error::${app} ${arch} ${image}@${digest} is labelled version '${label}', not ${expected}"
      failed=1
    fi
  done
done
exit "$failed"
