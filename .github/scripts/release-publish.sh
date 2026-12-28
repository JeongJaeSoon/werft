#!/usr/bin/env bash
# Gives a tag a GitHub Release that carries its manifest and, optionally, more
# files: `release-publish.sh <tag> <release-manifest.json> [<file>...]`, with
# GH_REPO and GH_TOKEN set (contents: write). The file RELEASE_NOTES names
# opens the Release's text.
#
# The Release is a draft until every file and the text have been read back, so
# nobody sees a release without its manifest or with half its bundle. A rerun of the same tag
# converges: a file already there with the same content passes, one with other
# content fails and nothing is overwritten, and a half-done earlier run (draft,
# missing or unfinished asset) is completed. Once published, the files and the
# tag are locked (GitHub's immutable releases), so a rerun only reads them. A
# *.json file is compared as JSON, any other byte for byte. A lookup that fails
# is never taken for "absent".
#
# Publishing never takes the "Latest" mark: GitHub would give it to whichever
# release was published last, a hotfix of an older line included. The mark is
# release-latest.sh's.
set -euo pipefail

tag="$1"
manifest="$2"
shift 2
repo="${GH_REPO:?}"
test "$(basename "$manifest")" = "release-manifest.json"

work="$(mktemp -d)"
trap 'rm -rf "${work:?}"' EXIT

# Prints "<id> <draft>", or nothing when the repository confirms there is no
# release for the tag. Drafts are listed too: `gh release view` cannot see them.
find_release() {
  local found
  # errexit does not reach into a command substitution: say it explicitly, or a
  # failed lookup reads as "no release".
  found="$(gh api --paginate "repos/${repo}/releases?per_page=100" \
    --jq ".[] | select(.tag_name == \"${tag}\") | \"\(.id) \(.draft)\"")" || return 1
  if [ "$(printf '%s' "$found" | grep -c .)" -gt 1 ]; then
    echo "::error::more than one release names ${tag}" >&2
    return 1
  fi
  printf '%s' "$found"
}

# Prints "<id> <state>" of the asset named $2 on release $1, nothing when absent.
find_asset() {
  gh api --paginate "repos/${repo}/releases/${1}/assets?per_page=100" \
    --jq ".[] | select(.name == \"${2}\") | \"\(.id) \(.state)\""
}

# Reads asset $3 of release $1 back and compares it with the local file $2.
# 0 same, 1 different or unreadable.
matches() {
  local release_id="$1" file="$2" name line asset_id state
  name="$(basename "$file")"
  line="$(find_asset "$release_id" "$name")" || return 1
  [ -n "$line" ] || return 1
  read -r asset_id state <<<"$line"
  [ "$state" = uploaded ] || return 1
  gh api -H "Accept: application/octet-stream" \
    "repos/${repo}/releases/assets/${asset_id}" >"${work}/remote" || return 1
  case "$name" in
    *.json)
      # Each jq on its own: its failure must not hide behind the comparison.
      local theirs ours
      theirs="$(jq -S . "${work}/remote")" || return 1
      ours="$(jq -S . "$file")" || return 1
      [ "$theirs" = "$ours" ]
      ;;
    *) cmp -s "${work}/remote" "$file" ;;
  esac
}

{
  [ -z "${RELEASE_NOTES:-}" ] || { cat "$RELEASE_NOTES" && echo; }
  echo "The manifest (release-manifest.json) holds the image digests, the worker runtime and the chart version."
} >"${work}/notes"

entry="$(find_release)"
if [ -z "$entry" ]; then
  flags=()
  case "$tag" in *-*) flags+=(--prerelease) ;; esac
  # gh puts these notes in front of the generated ones, whose categories come
  # from .github/release.yml.
  gh release create "$tag" --draft --verify-tag --title "$tag" --generate-notes \
    --notes-file "${work}/notes" \
    ${flags[@]+"${flags[@]}"}
  # The listing can lag behind the create by a moment.
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    entry="$(find_release)"
    [ -z "$entry" ] || break
    sleep 3
  done
fi
if [ -z "$entry" ]; then
  echo "::error::the release for ${tag} does not appear in the list" >&2
  exit 1
fi
read -r id draft <<<"$entry"

for file in "$manifest" "$@"; do
  asset="$(basename "$file")"
  if [ "$draft" != true ]; then
    if ! matches "$id" "$file"; then
      echo "::error::${tag} is published with a different ${asset}, or with none that can be read. A published release is not changed: if a rerun says the same, release the next version" >&2
      exit 1
    fi
    echo "${tag} is published with this ${asset}: a rerun"
    continue
  fi
  line="$(find_asset "$id" "$asset")"
  if [ -n "$line" ]; then
    read -r asset_id state <<<"$line"
    if [ "$state" = uploaded ]; then
      if ! matches "$id" "$file"; then
        echo "::error::${tag} already carries a different ${asset}; it is not replaced" >&2
        exit 1
      fi
      echo "${tag} already carries this ${asset}: a rerun"
    else
      # An upload that did not finish leaves a stub; it holds no content.
      gh api -X DELETE "repos/${repo}/releases/assets/${asset_id}"
      line=""
    fi
  fi
  if [ -z "$line" ]; then
    # A failed upload may still have lost a race to an identical one, so the
    # readback decides.
    gh release upload "$tag" "$file" || echo "upload failed, reading back" >&2
    if ! matches "$id" "$file"; then
      echo "::error::${tag} does not carry this ${asset} after the upload" >&2
      exit 1
    fi
  fi
done

if [ "$draft" = true ]; then
  # Every line of the text, as written: nothing cut, nothing masked.
  gh api "repos/${repo}/releases/${id}" --jq .body | tr -d '\r' >"${work}/body"
  if ! head -n "$(wc -l <"${work}/notes")" "${work}/body" | cmp - "${work}/notes"; then
    echo "::error::the text of the ${tag} draft is not the one written; it stays a draft" >&2
    exit 1
  fi
  gh api -X PATCH "repos/${repo}/releases/${id}" -F draft=false -f make_latest=false >/dev/null
fi
test "$(gh api "repos/${repo}/releases/${id}" --jq .draft)" = false
echo "${tag} is published with release-manifest.json${*:+ and $*}"
