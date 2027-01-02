#!/usr/bin/env bash
# The release steps of a main Images run (a push, or a manual retry), one
# subcommand each: `release-auto.sh detect|person|reviewers|free|tag`. Which
# commit is released and what it passed are release-pr.ts's and
# main-rehearsal.sh's to say.
#
#   detect  EVENT push: BEFORE and AFTER (the push's two commits): AFTER's top
#           CHANGELOG.md heading `## vX.Y.Z` is the release to make when BEFORE
#           lacks it, or when its section changed and it was never released;
#           otherwise this is an ordinary merge. Anything else that changes the
#           headings fails. A pull request runs it over its merge, so it fails
#           for what the push would fail for.
#           EVENT workflow_dispatch (a retry of a release whose run failed):
#           AFTER's top `## vX.Y.Z` heading, unless it was released. A version
#           that is taken and is no release fails. Names the v* tags that count
#           as no release. Writes `tag=` to GITHUB_OUTPUT either way.
#   person  this run, and its attempt, was started by a person's account, not by
#           an App or a bot; one that cannot be read is refused
#   reviewers  the `release` environment asks someone before a job of it runs;
#           settings that cannot be read are refused
#   free   TAG has no Release, and no tag but one on RELEASE_COMMIT that no run
#           made (also run again right before tagging)
#   tag     creates the annotated tag TAG at RELEASE_COMMIT and reads it back;
#           one already there, this run's own or no run's, is left as it is
#
# env: GH_REPO, GH_TOKEN; TAG and RELEASE_COMMIT for free/tag; EVENT, AFTER and
# (push) BEFORE for detect; GITHUB_RUN_ID for person and tag.
set -euo pipefail

repo="${GH_REPO:?}"
tags_script="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/scripts/lib/release-tags.sh"

fail() {
  echo "::error::$*" >&2
  exit 1
}

# Semver less build metadata, as chart-package.ts reads a tag: no leading zeros
# in a numeric part, and `+` cannot go in the helm.sh/chart label.
number='(0|[1-9][0-9]*)'
prerelease="(${number}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)"
version_pattern="^v${number}\\.${number}\\.${number}(-${prerelease}(\\.${prerelease})*)?\$"

headings() {
  # A commit with no CHANGELOG.md has no headings; that is not an error.
  { git show "$1:CHANGELOG.md" 2>/dev/null || true; } | sed -n 's/^## \(v[^[:space:]]*\).*/\1/p'
}

# The versions whose heading is nothing but the version, as release-tags.sh
# wants it on main.
exact() {
  { git show "$1:CHANGELOG.md" 2>/dev/null || true; } | sed -n 's/^## \(v[^[:space:]]*\)$/\1/p'
}

# Commit $2 keeps the heading of every release $1 lists, and the order of the
# versions: release-tags.sh could not find the newest release otherwise.
releases_kept() {
  local version state order
  for version in $(comm -23 <(exact "$1" | sort -u) <(exact "$2" | sort -u)); do
    state="$(bash "$tags_script" is "$version" "$1")" || fail "could not read tag ${version}"
    [ "$state" != release ] \
      || fail "${version} was released, and CHANGELOG.md no longer has the heading \"## ${version}\", exactly so. Put its section back under it"
  done
  order="$(exact "$2" | { grep -xE 'v[0-9]+\.[0-9]+\.[0-9]+' || true; })"
  [ "$order" = "$(sort -Vr <<<"$order")" ] || fail "the versions of CHANGELOG.md are out of order: put the newest first"
}

# The versions whose heading commit $2 puts back: released before commit $1,
# which has no such heading. They release nothing, wherever they stand.
headings_back() {
  local version state
  for version in $(comm -13 <(exact "$1" | sort -u) <(exact "$2" | sort -u)); do
    [[ "$version" =~ $version_pattern ]] || continue
    state="$(bash "$tags_script" hidden "$version" "$1")" || fail "could not read tag ${version}"
    [ "$state" != release ] || echo "$version"
  done
}

# The text under commit $1's heading of version $2.
section() {
  { git show "$1:CHANGELOG.md" 2>/dev/null || true; } \
    | awk -v heading="## $2" '/^## / { inside = ($0 == heading) } inside'
}

# The checks a version heading passes before it is a release.
check_version() {
  local version="$1"
  [[ "$version" =~ $version_pattern ]] \
    || fail "'${version}' is not v<major>.<minor>.<patch>[-<prerelease>]"
  # Helm parses the numbers as uint64, and a label value must end in an
  # alphanumeric. Both fail only after the images are published, so refuse here.
  [[ ! "$version" =~ [0-9]{19} ]] || fail "'${version}' has a number of 19 or more digits"
  [[ "$version" =~ [0-9A-Za-z]$ ]] || fail "'${version}' must end in a letter or digit to be a chart label"
  # chart-package.ts rejects a helm.sh/chart label "werft-<version>" over 63
  # characters, and by then the images are published: refuse it here.
  [ "${#version}" -le 58 ] || fail "'${version}' is too long: the chart label werft-${version#v} would pass 63 characters"
}

detect() {
  case "${EVENT:?}" in
    push) detect_push ;;
    workflow_dispatch) detect_retry ;;
    *) fail "no release is read from a ${EVENT} run" ;;
  esac
  if [ -n "$tag" ]; then
    grep -qxF "$tag" <<<"$(exact "$AFTER")" || fail "the heading of ${tag} in CHANGELOG.md has to be exactly \"## ${tag}\""
    others="$(bash "$tags_script" others)" || fail "could not read the v* tags"
    [ -z "$others" ] || sed 's/^/::warning::not counted as a release: /' <<<"$others" >&2
  fi
  echo "release tag: ${tag:-none}"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "tag=${tag}" >>"$GITHUB_OUTPUT"
  fi
}

# A manual run on main retries the top version heading when no run made it:
# a release whose checks failed has no tag. It releases the commit the merged
# release pull request had, whatever main got since. A published version is not
# retried; one with a tag or a Release that is not out fails, and says how it
# goes on.
detect_retry() {
  local after="${AFTER:?}" top dup why state
  [[ "$after" =~ ^[0-9a-f]{40}$ ]] || fail "'${after}' is not a commit"
  dup="$(headings "$after" | sort | uniq -d)"
  [ -z "$dup" ] || fail "CHANGELOG.md has more than one section for ${dup//$'\n'/, }"
  top="$(headings "$after" | sed -n 1p)"
  tag=""
  [ -n "$top" ] || return 0
  check_version "$top"
  why="$(taken "$top")"
  if [ -n "$why" ]; then
    state="$(bash "$tags_script" published "$top")" || fail "could not read the release ${top}"
    case "$state" in
      release) echo "${top} is not retried: ${why}" ;;
      *"Release is not published") fail "${top} has a tag and no published Release, so it is not out. Re-run the failed jobs of the Images run that made the tag, or give it up and merge the release pull request, which takes its entries into the next number" ;;
      *) fail "$why" ;;
    esac
    return 0
  fi
  tag="$top"
}

detect_push() {
  local before="${BEFORE:?}" after="${AFTER:?}" old new gone dup top why back
  [[ "$before" =~ ^[0-9a-f]{40}$ && "$after" =~ ^[0-9a-f]{40}$ ]] \
    || fail "the push range is not two commits: ${before}..${after}"
  [[ ! "$before" =~ ^0+$ ]] || fail "the push has no previous commit, so no release can be read from it"
  git cat-file -e "${before}^{commit}" 2>/dev/null || fail "commit ${before} is not in the checkout"
  # A rewritten history compares unrelated trees, and every old heading would look new.
  git merge-base --is-ancestor "$before" "$after" \
    || fail "${before} is not an ancestor of ${after}; the history was rewritten"

  old="$(headings "$before" | sort -u)"
  new="$(headings "$after" | sort -u)"
  dup="$(headings "$after" | sort | uniq -d)"
  [ -z "$dup" ] || fail "CHANGELOG.md has more than one section for ${dup//$'\n'/, }"
  added="$(comm -13 <(printf '%s\n' "$old") <(printf '%s\n' "$new") | sed '/^$/d')"
  gone="$(comm -23 <(printf '%s\n' "$old") <(printf '%s\n' "$new") | sed '/^$/d')"

  top="$(headings "$after" | sed -n 1p)"

  tag=""
  back="$(headings_back "$before" "$after")"
  [ -z "$back" ] || added="$(grep -vxF "$back" <<<"$added" || true)"
  if [ -n "$added" ]; then
    [ "$(printf '%s\n' "$added" | wc -l)" -eq 1 ] \
      || fail "this push adds more than one version section: ${added//$'\n'/, }"
    [ "$added" = "$top" ] || fail "${added} is not the top version section"
    # A version that was never released may go on under a higher number.
    if [ -n "$gone" ]; then
      why="not the top version"
      if [ "$gone" = "$(headings "$before" | sed -n 1p)" ]; then
        why="$(taken "$gone")"
        [ -z "$why" ] || is_released "$gone" "$before" || why=""
      fi
      [ -z "$why" ] || fail "${added} appears where ${gone//$'\n'/, } was (${why}): a renamed section is not a release"
    fi
    releases_kept "$before" "$after"
  else
    releases_kept "$before" "$after"
    ! grep -qxF "$top" <<<"$back" || return 0
    # The top section changed under its own heading: more entries for a version
    # whose release was refused. A released one's text may be corrected.
    [ -n "$top" ] && [ "$(section "$before" "$top")" != "$(section "$after" "$top")" ] || return 0
    why="$(taken "$top")"
    [ -z "$why" ] || ! is_released "$top" "$before" || return 0
  fi
  check_version "$top"
  tag="$top"
  why="$(taken "$tag")"
  [ -z "$why" ] || fail "$why"
}

# Sets `tag_at` to the commit tag $1 is on, empty without the tag, and `tag_run`
# to the Images run that made it, empty for a tag made otherwise. Only a
# confirmed 404 is an absent tag: a lookup that fails fails.
find_tag() {
  local out kind id
  tag_at=""
  tag_run=""
  if ! out="$(gh api "repos/${repo}/git/ref/tags/$1" --jq '"\(.object.type) \(.object.sha)"' 2>&1)"; then
    [[ "$out" == *"HTTP 404"* ]] || fail "could not look up tag $1: ${out}"
    return 0
  fi
  read -r kind id <<<"$out"
  tag_at="$id"
  if [ "$kind" = tag ]; then
    out="$(gh api "repos/${repo}/git/tags/${id}" --jq '"\(.object.sha) \(.message)"')" \
      || fail "could not read tag $1"
    tag_at="${out%% *}"
    tag_run="$(sed -n 's/^Created by the Images run \([0-9][0-9]*\) .*/\1/p' <<<"$out" | sed -n 1p)"
  fi
  [ -n "$tag_at" ] || fail "could not read the commit of tag $1"
}

# Prints why the version $1 cannot be released, nothing when it can. A tag no
# run made on the commit to be released is in nobody's way when it counts as
# the release (release-tags.sh).
taken() {
  local tag="$1" sha="${RELEASE_COMMIT:-${AFTER:?}}" found state
  find_tag "$tag"
  if [ -n "$tag_at" ] && [ "$tag_at" != "$sha" ]; then
    echo "tag ${tag} already exists on another commit, ${tag_at}. Choose a higher number in the release pull request"
    return 0
  fi
  if [ -n "$tag_run" ]; then
    echo "tag ${tag} already exists, made by Images run ${tag_run}; a version is never released twice"
    return 0
  fi
  if [ -n "$tag_at" ]; then
    state="$(bash "$tags_script" is "$tag" ${AFTER:+"$AFTER"})" || fail "could not read tag ${tag}"
    if [ "$state" != release ]; then
      echo "tag ${tag} already exists on ${sha} and does not count as a release (${state#other: }). Release a higher number: release-pr.yml, run on main, opens the release pull request with one"
      return 0
    fi
  fi
  # A draft Release holds a tag name without a tag.
  found="$(gh api --paginate "repos/${repo}/releases?per_page=100" \
    --jq ".[] | select(.tag_name == \"${tag}\") | .id")" || fail "could not list releases"
  [ -z "$found" ] || echo "a Release for ${tag} already exists"
}

# Whether the version $1, which is taken, was released: by its tag, or by a
# Release that has none. $2 is the commit of main to judge by, when a later
# one may have renamed the version. In a checkout with the history of main or an origin.
is_released() {
  local state
  state="$(bash "$tags_script" is "$1" "${2:-}")" || fail "could not read tag $1"
  [[ "$state" != other:* ]]
}

# A merge's run is of who merged, or of who turned on auto-merge.
person() {
  local run="${GITHUB_RUN_ID:?}" who
  who="$(gh api "repos/${repo}/actions/runs/${run}" \
    --jq '[.actor, .triggering_actor] | map("\(.type):\(.login)") | join(" ")')" \
    || fail "could not read who started run ${run}, so this run releases nothing"
  [[ "$who" =~ ^User:[^\ ]+\ User:[^\ ]+$ ]] \
    || fail "only a person's account starts a release, and this run is of ${who:-nobody}. A person starts it with: gh workflow run images.yml --ref main"
  echo "started by ${who}"
}

reviewers() {
  local count
  count="$(gh api "repos/${repo}/environments/release" \
    --jq '[.protection_rules[]? | select(.type == "required_reviewers") | .reviewers[]?] | length')" \
    || fail "could not read the release environment, so this run releases nothing"
  [[ "$count" =~ ^[1-9][0-9]*$ ]] \
    || fail "the release environment has no required reviewer, so nothing would wait for the confirmation. Add one in Settings > Environments > release, then re-run the failed jobs"
  echo "the release environment asks ${count} reviewer(s)"
}

free() {
  local why
  : "${RELEASE_COMMIT:?}"
  why="$(taken "${TAG:?}")"
  [ -z "$why" ] || fail "$why"
}

tag() {
  local tag="${TAG:?}" sha="${RELEASE_COMMIT:?}" run="${GITHUB_RUN_ID:?}" obj peeled message
  message="$(printf '%s\n\nCreated by the Images run %s after the release approval' "$tag" "$run")"
  find_tag "$tag"
  # This run's own earlier attempt, or a tag somebody made right here, which
  # `free` lets pass only when it counts as the release.
  if [ "$tag_at" != "$sha" ] || [ "$tag_run" != "$run" ]; then free; fi
  if [ -n "$tag_at" ]; then
    echo "${tag} is already on ${sha}"
    return 0
  fi
  obj="$(gh api -X POST "repos/${repo}/git/tags" \
    -f tag="$tag" -f message="$message" -f object="$sha" -f type=commit \
    -f "tagger[name]=github-actions[bot]" \
    -f "tagger[email]=41898282+github-actions[bot]@users.noreply.github.com" \
    --jq .sha)" || fail "could not create the tag object for ${tag}"
  # 422 means another run made the ref first: nothing is overwritten.
  gh api -X POST "repos/${repo}/git/refs" -f ref="refs/tags/${tag}" -f sha="$obj" >/dev/null \
    || fail "could not create refs/tags/${tag}. If GitHub answered 403, main has changed a workflow file and no branch holds this commit's. Make one, then re-run the failed jobs: git push origin ${sha}:refs/heads/release/candidate-${sha:0:12}"
  peeled="$(gh api "repos/${repo}/git/tags/${obj}" --jq .object.sha)" || fail "could not read tag ${tag} back"
  [ "$peeled" = "$sha" ] || fail "tag ${tag} points at ${peeled}, not the approved ${sha}"
  echo "tagged ${tag} at ${sha}"
}

case "${1:-}" in
  detect | person | reviewers | free | tag) "$1" ;;
  *)
    echo "usage: release-auto.sh detect|person|reviewers|free|tag" >&2
    exit 2
    ;;
esac
