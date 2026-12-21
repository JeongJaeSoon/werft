#!/usr/bin/env bash
# The org.opencontainers.image.version label of both platforms of the
# control-host and worker indexes index-main staged (staged-digests,
# <staged-dir>/<app>.json), held to the version read straight from this
# commit: for a release (TAG set) CHANGELOG.md's top `## vX.Y.Z` heading, not
# release-detect's answer; otherwise the commit sha image-version builds as.
#
#   assert-release-labels.sh <staged-dir>
#
# Env: GITHUB_SHA, TAG (empty: no release), CHANGELOG (default CHANGELOG.md).
set -euo pipefail

staged="${1:?usage: assert-release-labels.sh <staged-dir>}"
if [ -n "${TAG:-}" ]; then
  expected="$(sed -n 's/^## \(v[0-9][^[:space:]]*\).*$/\1/p' "${CHANGELOG:-CHANGELOG.md}" | head -n 1)"
  [ -n "$expected" ] || {
    echo "::error::${CHANGELOG:-CHANGELOG.md} has no ## vX.Y.Z heading"
    exit 1
  }
else
  expected="${GITHUB_SHA:?}"
fi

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
