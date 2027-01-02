#!/usr/bin/env bash
# The single-server release bundle: `test-ops-bundle.sh <tag> <release-manifest.json> <out dir>`
# writes werft-test-ops-<tag>.tar.gz and its .sha256 into <out dir>.
#
# The bundle carries the compose files, the scripts, the packages/db files the
# compose files mount and the release's own manifest, in the checkout's
# layout, so scripts/test-ops.sh runs from it unchanged. It holds no image:
# those are the digests the manifest names. Run from the repository root at
# the tag's commit. GNU tar and gzip make the archive byte-for-byte
# reproducible, which release-publish.sh relies on for a rerun.
#
# `test-ops-bundle.sh --inputs` prints, one per line, every checkout path the
# bundle is made of (this script included) and builds nothing: images.yml's
# plan reads it to tell whether a main push changed the bundle.
set -euo pipefail

# What a bundle holds beyond the files compose.core.yml mounts.
FILES=(
  LICENSE
  LICENSE-FREEE.md
  scripts/test-ops.sh
  scripts/prepare-xfs.sh
  scripts/lib/backup-lib.sh
  scripts/lib/test-ops.ts
  infra/compose.core.yml
  infra/compose.conversation-runtime.yml
  infra/compose.localstack.yml
  infra/compose.test-ops.yml
  infra/compose.test-ops.localstack.yml
  infra/compose.test-ops.s3.yml
  infra/compose.version.control-host.yml
  infra/compose.version.egress-proxy.yml
  infra/localstack/init/10-create-resources.sh
  infra/test-ops.env.example
  infra/test-ops.release.example.json
)

# The files core mounts (migrate's role step), read from core so the two
# cannot drift.
# A command substitution, not a process one: a failed sed stops the script.
mounts=$(sed -n 's|^ *- \.\./\(packages/db/[^:]*\):.*|\1|p' infra/compose.core.yml)
mounted=()
while IFS= read -r path; do [ -z "$path" ] || mounted+=("$path"); done <<<"$mounts"
test "${#mounted[@]}" -gt 0 || { echo "::error::compose.core.yml mounts no file of packages/db" >&2; exit 1; }

if [ "${1:-}" = --inputs ]; then
  printf '%s\n' .github/scripts/test-ops-bundle.sh "${FILES[@]}" "${mounted[@]}"
  exit 0
fi

tag="$1"
manifest="$2"
out="$3"
name="werft-test-ops-${tag}"

grep -q 'GNU tar' <<<"$(tar --version 2>/dev/null)" || { echo "::error::GNU tar is required" >&2; exit 1; }
jq -e '.tag and .commit and .images["control-host"].digest and .images.worker.digest and .images["egress-proxy"].digest' "$manifest" >/dev/null \
  || { echo "::error::$manifest is not a release manifest" >&2; exit 1; }
test "$(jq -r .tag "$manifest")" = "$tag" || { echo "::error::$manifest is the manifest of $(jq -r .tag "$manifest"), not $tag" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "${work:?}"' EXIT
stage="${work}/${name}"
for path in "${FILES[@]}" "${mounted[@]}"; do
  test -f "$path" || { echo "::error::$path is missing" >&2; exit 1; }
  mkdir -p "${stage}/$(dirname "$path")"
  cp "$path" "${stage}/${path}"
done
cp "$manifest" "${stage}/release-manifest.json"
jq -n --arg tag "$tag" --arg commit "$(jq -r .commit "$manifest")" '{tag: $tag, commit: $commit}' >"${stage}/BUNDLE"

(
  cd "$stage"
  find . -type f ! -name SHA256SUMS | sed 's|^\./||' | LC_ALL=C sort | while IFS= read -r file; do
    printf '%s  %s\n' "$(sha256sum "$file" | cut -d' ' -f1)" "$file"
  done >SHA256SUMS
)

mkdir -p "$out"
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode='u=rwX,go=rX' \
  -C "$work" -cf - "$name" | gzip -n -9 >"${out}/${name}.tar.gz"
(cd "$out" && sha256sum "${name}.tar.gz" >"${name}.tar.gz.sha256")
echo "${out}/${name}.tar.gz"
