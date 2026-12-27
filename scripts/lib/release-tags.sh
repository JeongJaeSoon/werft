#!/usr/bin/env bash
# Which v* tags are releases. Anyone who may push can make a tag, and none can
# be moved or deleted, so whatever looks for a release asks here and passes
# over the rest. In the root of a checkout whose origin is the repository:
#
#   release-tags.sh is TAG [COMMIT]  prints `release`, `absent`, or `other: <why>`,
#                            with main as it was at COMMIT
#   release-tags.sh newest   prints the newest version of this checkout's
#                            CHANGELOG.md that is a release, and has its tag here
#   release-tags.sh published TAG  the same as `is`, but a release only once its
#                            GitHub Release is published (GH_REPO, GH_TOKEN)
#   release-tags.sh before-head  the same as `newest`, of the published ones
#                            that do not hold HEAD
#   release-tags.sh others   a line for each v* tag of origin passed over: one
#                            of no version in CHANGELOG.md, or one that would
#                            stand before the newest release
#
# A release's tag is on the commit of main that released its version: that
# commit's CHANGELOG.md lists the version first, and either it is the commit
# that added the heading, or a release run made the tag (a retry releases a
# later commit). A question that cannot be answered fails.
set -euo pipefail

scratch=""
trap '[ -z "$scratch" ] || rm -rf "$scratch"' EXIT

die() {
  echo "::error::$*" >&2
  exit 1
}

shallow="$(git rev-parse --is-shallow-repository)"
from=""
main=""
as_of=""
# Where main's history is read. A shallow checkout has none, and stays as it
# is: a bare clone of the commits alone answers for it.
open_history() {
  [ -z "$from" ] || return 0
  if [ "$shallow" = false ]; then
    from=.
    main=refs/remotes/origin/main
    git rev-parse --verify --quiet "$main" >/dev/null || main=HEAD
    main="${as_of:-$main}"
    return 0
  fi
  scratch="$(mktemp -d)"
  git clone --quiet --bare --no-tags --filter=tree:0 --single-branch --branch main \
    "$(git remote get-url origin)" "$scratch" || die "could not read main's history"
  from="$scratch"
  main="${as_of:-refs/heads/main}"
}

# Sets `listed` to the versions CHANGELOG.md of commit $1 lists, in order.
read_listed() {
  local file text
  listed=""
  file="$(git -C "$from" ls-tree --name-only "$1" CHANGELOG.md)" || die "could not read $1"
  [ -n "$file" ] || return 0
  text="$(git -C "$from" show "$1:CHANGELOG.md")" || die "could not read CHANGELOG.md of $1"
  listed="$(sed -n 's/^## \(v[^[:space:]]*\).*/\1/p' <<<"$text")"
}

# Sets `state` to what `is` prints of tag $1, and `commit` to its commit.
classify() {
  local tag="$1" ref="refs/tags/$1" found made
  commit=""
  if ! git rev-parse --verify --quiet "$ref" >/dev/null; then
    found="$(git ls-remote origin "$ref")" || die "git ls-remote origin ${ref} failed"
    if [ -z "$found" ]; then
      state=absent
      return 0
    fi
    # --depth in a full clone would cut the history its worktrees share.
    if [ "$shallow" = true ]; then
      git fetch --quiet --no-tags --depth=1 origin "$ref:$ref" || die "could not fetch ${tag}"
    else
      git fetch --quiet --no-tags origin "$ref:$ref" || die "could not fetch ${tag}"
    fi
  fi
  open_history
  if ! commit="$(git rev-parse --verify --quiet "$ref^{commit}")"; then
    state="other: it names no commit"
    return 0
  fi
  found="$(git -C "$from" rev-list "$main")" || die "could not read main's history"
  if ! grep -qxF "$commit" <<<"$found"; then
    state="other: ${commit} is not on main"
    return 0
  fi
  read_listed "$main"
  if ! grep -qxF "$tag" <<<"$listed"; then
    state="other: main's CHANGELOG.md does not list it"
    return 0
  fi
  read_listed "$commit"
  if [ "$(sed -n 1p <<<"$listed")" != "$tag" ]; then
    state="other: ${commit} is not the commit that released it"
    return 0
  fi
  state=release
  made="$(git for-each-ref --format='%(objecttype) %(contents)' "$ref")"
  if [[ "$made" == "tag "* ]] && grep -q '^Created by the Images run [0-9][0-9]* ' <<<"$made"; then
    return 0
  fi
  if git -C "$from" rev-parse --verify --quiet "$commit^" >/dev/null; then
    read_listed "$commit^"
    ! grep -qxF "$tag" <<<"$listed" \
      || state="other: no release run made it, and ${commit} is not the commit that added the version"
  fi
}

# `classify`, where a version whose Release is absent or a draft is no release.
published=""
classify_published() {
  classify "$1"
  [ "$state" = release ] || return 0
  if [ -z "$published" ]; then
    published="$(gh api --paginate "repos/${GH_REPO:?}/releases?per_page=100" \
      --jq '.[] | select(.draft == false) | .tag_name')" || die "could not list the releases"
  fi
  grep -qxF "$1" <<<"$published" || state="other: its Release is not published"
}

versions() {
  sed -n 's/^## \(v[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$/\1/p' CHANGELOG.md
}

newest() {
  local version
  for version in $(versions); do
    if [ "${1:-}" = before-head ]; then classify_published "$version"; else classify "$version"; fi
    [ "$state" = release ] || continue
    if [ "${1:-}" = before-head ] && git merge-base --is-ancestor HEAD "$commit"; then continue; fi
    echo "$version"
    return 0
  done
  [ "${1:-}" != before-head ] || die "no version of CHANGELOG.md before $(git rev-parse HEAD) has a release tag and a published Release"
  die "no version of CHANGELOG.md has a release tag"
}

others() {
  local tags tag version
  tags="$(git ls-remote --refs origin 'refs/tags/v*')" || die "git ls-remote origin failed"
  while IFS= read -r tag; do
    [ -n "$tag" ] || continue
    grep -qE "^## ${tag//./\\.}([[:space:]]|\$)" CHANGELOG.md || echo "${tag}: CHANGELOG.md does not list it"
  done < <(sed 's|.*refs/tags/||' <<<"$tags")
  for version in $(versions); do
    classify "$version"
    case "$state" in
      release) return 0 ;;
      other:*) echo "${version}: ${state#other: }" ;;
    esac
  done
}

case "${1:-}" in
  is)
    as_of="${3:-}"
    classify "${2:?}"
    echo "$state"
    ;;
  published)
    classify_published "${2:?}"
    echo "$state"
    ;;
  newest) newest ;;
  before-head) newest before-head ;;
  others) others ;;
  *)
    echo "usage: release-tags.sh is TAG [COMMIT] | published TAG | newest | before-head | others" >&2
    exit 2
    ;;
esac
