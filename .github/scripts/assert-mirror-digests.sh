#!/usr/bin/env bash
# Every ghcr.io/<owner>/werft-ci/<name>@sha256 reference in the tracked tree
# names a digest the last successful CI image mirror run on main copied for
# <name> (the ci-image-mirror.yml matrix at that run's commit), and ghcr serves
# it without a login. A reference to an image the mirror never copied, or to
# another digest of it, fails: a release would pull what CI never ran.
#
# Env: GH_REPO, GH_TOKEN. Run from the repository root.
set -euo pipefail

mirror_sha="$(gh api "repos/${GH_REPO:?}/actions/workflows/ci-image-mirror.yml/runs?branch=main&status=success&per_page=1" \
  --jq '.workflow_runs[0].head_sha // ""')"
[ -n "$mirror_sha" ] || {
  echo "::error::no successful CI image mirror run on main"
  exit 1
}
mirrored="$(gh api -H 'Accept: application/vnd.github.raw' \
  "repos/${GH_REPO}/contents/.github/workflows/ci-image-mirror.yml?ref=${mirror_sha}" |
  awk '$1 == "-" && $2 == "name:" { name = $3 } $1 == "digest:" { print name, $2 }')"
[ -n "$mirrored" ] || {
  echo "::error::the mirror matrix at ${mirror_sha} lists no digest"
  exit 1
}
echo "mirror run of ${mirror_sha}: $(wc -l <<<"$mirrored" | tr -d ' ') images"

# git grep exits 1 when nothing matches; the check below names that.
refs="$({ git grep -hoE 'ghcr\.io/[a-z0-9_.-]+/werft-ci/[a-z0-9-]+(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}' || true; } | sort -u)"
[ -n "$refs" ] || {
  echo "::error::the tree names no werft-ci image"
  exit 1
}

failed=0
while read -r ref; do
  image="${ref%@*}"
  digest="${ref#*@}"
  name="${image##*/werft-ci/}"
  name="${name%%:*}"
  # One name may be mirrored under several digests: any one of them counts.
  want="$(awk -v name="$name" '$1 == name { printf "%s%s", sep, $2; sep = ", " }' <<<"$mirrored")"
  if [ -z "$want" ]; then
    echo "::error::${ref}: the mirror run of ${mirror_sha} copied no ${name}"
    failed=1
  elif ! grep -qxF "$name $digest" <<<"$mirrored"; then
    echo "::error::${ref}: the mirror run of ${mirror_sha} copied ${name}@${want}"
    failed=1
  elif ! skopeo inspect --raw "docker://${image%%:*}@${digest}" >/dev/null; then
    echo "::error::${ref}: ghcr does not serve it without a login"
    failed=1
  else
    echo "mirror ok: ${ref}"
  fi
done <<<"$refs"
exit "$failed"
