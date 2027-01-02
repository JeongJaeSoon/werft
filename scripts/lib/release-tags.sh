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
#   release-tags.sh newest-published  the same as `newest`, of the published ones
#   release-tags.sh before-head  the same, of those that do not hold HEAD
#   release-tags.sh hidden TAG COMMIT  what `is` would print once main as it was
#                            at COMMIT had the heading of TAG back; a tag that
#                            no release run made needs its Release published too
#   release-tags.sh others   a line for each v* tag of origin passed over: one
#                            of no version in CHANGELOG.md, or one that would
#                            stand before the newest release
#
# A release's tag is on the commit of main that released its version: that
# commit's CHANGELOG.md lists the version first, and either it is the commit
# that added the heading, or a release run made the tag (a retry releases a
# later commit). Or, made by a release run, it is on the one commit that run put
# on a commit of main, holding nothing but the collected text: main's version
# heading comes with that release's pull request, merged before the tag.
# A question that cannot be answered fails, and so does every one while CHANGELOG.md hides a release: its heading `## vX.Y.Z` gone or
# changed, or the versions out of order. An older release would answer. The
# checkout that puts main's right again is answered.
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
restored=""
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

# Sets `listed` to the versions CHANGELOG.md of commit $1 lists, in order, and
# `headings` to its whole headings.
read_listed() {
  local file text
  listed=""
  headings=""
  file="$(git -C "$from" ls-tree --name-only "$1" CHANGELOG.md)" || die "could not read $1"
  [ -n "$file" ] || return 0
  text="$(git -C "$from" show "$1:CHANGELOG.md")" || die "could not read CHANGELOG.md of $1"
  listed="$(sed -n 's/^## \(v[^[:space:]]*\).*/\1/p' <<<"$text")"
  headings="$(sed -n '/^## v/p' <<<"$text")"
}

# Whether commit $1 is one commit on one of the commits $2 lists, and changes
# only what release-pr.ts collects the release's text from and into.
collected_on() {
  local parent more line path changed
  read -r _ parent more <<<"$(git -C "$from" rev-list --parents -n 1 "$1")"
  [ -n "$parent" ] && [ -z "$more" ] && grep -qxF "$parent" <<<"$2" || return 1
  changed="$(git -C "$from" diff-tree -r --no-renames --name-status "$parent" "$1")" || die "could not read what ${1} changes"
  while IFS= read -r line; do
    path="${line#?$'\t'}"
    case "$line" in
      M$'\t'CHANGELOG.md) ;;
      D$'\t'changelog.d/* | D$'\t'apps/docs/content/upgrade.d/* | D$'\t'scripts/lib/worker-protocol-accepted/*) ;;
      M$'\t'apps/docs/content/docs/run-server/self-hosting/upgrade-*)
        [[ "${path##*/self-hosting/}" =~ ^upgrade-(compose|kubernetes)(\.en|\.ja)?\.mdx$ ]] || return 1
        ;;
      *) return 1 ;;
    esac
  done <<<"$changed"
}

# Sets `state` to what `is` prints of tag $1, `commit` to its commit, and
# `by_run` for a release whose tag a release run made.
classify() {
  local tag="$1" ref="refs/tags/$1" found made on_main="$restored"
  commit=""
  by_run=""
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
  made="$(git for-each-ref --format='%(objecttype) %(contents)' "$ref")"
  if [[ "$made" == "tag "* ]] && grep -q '^Created by the Images run [0-9][0-9]* ' <<<"$made"; then by_run=1; fi
  if ! grep -qxF "$commit" <<<"$found"; then
    state="other: ${commit} is not on main"
    [ -n "$by_run" ] || return 0
    [ "$from" = . ] || git -C "$from" fetch --quiet --no-tags origin "$ref:$ref" || die "could not fetch ${tag}"
    collected_on "$commit" "$found" || { by_run=""; return 0; }
  fi
  read_listed "$main"
  ! grep -qxF "## $tag" <<<"$headings" || on_main=1
  read_listed "$commit"
  if [ "$(sed -n 1p <<<"$listed")" != "$tag" ]; then
    state="other: ${commit} is not the commit that released it"
    [ -n "$on_main" ] || state="other: main's CHANGELOG.md does not list it"
    by_run=""
    return 0
  fi
  state=release
  if [ -n "$by_run" ]; then
    [ -n "$on_main" ] || grep -qxF "## $tag" CHANGELOG.md || die "a release run made ${tag}, and main's CHANGELOG.md has no heading that is exactly \"## ${tag}\". Put its section back under that heading, in the order of the versions, with a pull request; then run this again"
    return 0
  fi
  if [ -z "$on_main" ]; then
    state="other: main's CHANGELOG.md does not list it"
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

stable='s/^## \(v[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$/\1/p'
versions() {
  sed -n "$stable" CHANGELOG.md
}

# Sets `tags` to every v* tag of origin.
read_tags() {
  tags="$(git ls-remote --refs origin 'refs/tags/v*')" || die "git ls-remote origin failed"
  tags="$(sed 's|.*refs/tags/||' <<<"$tags")"
}

# Fails while CHANGELOG.md hides a release (see the top).
no_release_hidden() {
  local all tag tags order
  order="$(versions)"
  [ "$order" = "$(sort -Vr <<<"$order")" ] \
    || die "the versions of CHANGELOG.md are out of order. Put the newest first again with a pull request; then run this again"
  open_history
  read_listed "$main"
  all="$headings"
  read_tags
  for tag in $tags; do
    # `classify` fails for a release that neither main nor this checkout lists.
    grep -qxF "## $tag" <<<"$all" || classify "$tag"
  done
}

newest() {
  local version
  no_release_hidden
  for version in $(versions); do
    if [ -n "${1:-}" ]; then classify_published "$version"; else classify "$version"; fi
    [ "$state" = release ] || continue
    if [ "${1:-}" = before-head ] && git merge-base --is-ancestor HEAD "$commit"; then continue; fi
    echo "$version"
    return 0
  done
  [ -z "${1:-}" ] || die "no version of CHANGELOG.md$([ "$1" != before-head ] || echo " before $(git rev-parse HEAD)") has a release tag and a published Release"
  die "no version of CHANGELOG.md has a release tag"
}

others() {
  local tags tag version
  read_tags
  for tag in $tags; do
    grep -qxF "## $tag" CHANGELOG.md || echo "${tag}: CHANGELOG.md does not list it"
  done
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
  hidden)
    as_of="${3:?}"
    restored=1
    classify "${2:?}"
    if [ "$state" = release ] && [ -z "$by_run" ]; then classify_published "$2"; fi
    echo "$state"
    ;;
  newest) newest ;;
  newest-published | before-head) newest "$1" ;;
  others) others ;;
  *)
    echo "usage: release-tags.sh is TAG [COMMIT] | published TAG | hidden TAG COMMIT | newest | newest-published | before-head | others" >&2
    exit 2
    ;;
esac
