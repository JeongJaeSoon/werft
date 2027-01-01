#!/usr/bin/env bash
# The release steps of a main Images run (a push, or a manual retry), one subcommand each, in the
# order the jobs run them: `release-auto.sh detect|ci|main-chain|conformance|k8s-smoke|k8s-upgrade|suites|person|reviewers|free|tag`,
# and `image-version` for the publish jobs.
#
#   detect  EVENT push: BEFORE and AFTER (the push's two commits): AFTER's top
#           CHANGELOG.md heading `## vX.Y.Z` is the release to make when BEFORE
#           lacks it, or when its section changed and it was never released;
#           otherwise this is an ordinary merge. Anything else that changes the
#           headings fails, and so does a release commit that
#           still holds changelog fragments (changelog.d/*.md other than
#           README.md) or upgrade notes (apps/docs/content/upgrade.d/):
#           release-pr.ts collects them into the heading and the pages.
#           A retry is refused on a fragment too. A pull request runs it over
#           its merge, so it fails for what the push would fail for.
#           EVENT workflow_dispatch (a retry of a release whose run failed):
#           AFTER's top `## vX.Y.Z` heading, unless it was released. A version
#           whose tag is on another commit and is no release fails. Names the
#           v* tags that count as no release. Writes `tag=` to GITHUB_OUTPUT either way.
#   ci      waits for the ci.yml push run of GITHUB_SHA and requires success
#   main-chain  main's chain of GITHUB_SHA got through chart-publish-main:
#           EVENT push waits for this run's (GITHUB_RUN_ID), a retry reads the
#           push run of the commit (it promotes no main-<12> of its own)
#   conformance  a ci.yml push or manual run of GITHUB_SHA passed the
#           conformance suite on every engine (no pull request runs it)
#   k8s-smoke  a ci.yml push or manual run of GITHUB_SHA passed its two jobs
#           (k8s-smoke and k8s-smoke-levels), or
#           is the main push that skipped it for the PR run of its tree that
#           passed it; none found stops the release, it is not run in its place
#   k8s-upgrade  a k8s-upgrade.yml run of GITHUB_SHA passed the upgrade from
#           the published release before (release-tags.sh before-head);
#           waits for one still going
#   suite ONLY  a ci.yml push or manual run of GITHUB_SHA passed the suite
#           ci.yml's `only=ONLY` runs (release_suites below)
#   suites  every one of those
#   person  this run, and its attempt, was started by a person's account, not by
#           an App or a bot; one that cannot be read is refused
#   reviewers  the `release` environment asks someone before a job of it runs;
#           settings that cannot be read are refused
#   free   TAG has no Release, and no tag but one on GITHUB_SHA that no run made
#           (also run again right before tagging)
#   tag     creates the annotated tag TAG at GITHUB_SHA and reads it back; one
#           already there, this run's own or no run's, is left as it is
#   image-version  the WERFT_VERSION a run's images are built as, written to
#           GITHUB_OUTPUT as `version=`: on a main push or
#           retry, the tag `detect` reads, so the digest a release promotes
#           already says its version; otherwise GITHUB_SHA. A detect that
#           fails builds as the commit and fails nothing: release-stage.sh
#           refuses to release a digest built as anything but the tag.
#
# env: GH_REPO, GH_TOKEN, GITHUB_SHA; TAG for free/tag; EVENT, AFTER and (push)
# BEFORE for detect and image-version, which also reads GITHUB_REF;
# GITHUB_RUN_ID for person, tag and (push) main-chain; EVENT for main-chain.
# CI_WAIT_SECONDS (default 5400) bounds the wait in `ci`, MAIN_CHAIN_WAIT_SECONDS
# (default 3600) the one in `main-chain`; CI_POLL_SECONDS (default 60) is the
# poll interval of both. release-gate's timeout-minutes covers the two.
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
# a release whose checks failed has no tag, and the push that fixes it adds
# no heading. A published version is not retried; one with a tag or a Release
# that is not out fails, and says how it goes on.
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
  # A retry releases main's head, so the pull requests merged after the
  # refused push ship in this version too: their fragments go in its section.
  fragments_collected "$after" "$top"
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
  fragments_collected "$after" "$top"
  tag="$top"
  TAG="$tag" free
}

fragment_names() {
  git ls-tree --name-only "$1" changelog.d/ apps/docs/content/upgrade.d/ | { grep -vxF changelog.d/README.md || true; }
}

# A fragment in the commit released as $2 is an entry of that release missing
# from its section, or from the upgrade pages.
fragments_collected() {
  local left
  left="$(fragment_names "$1")"
  [ -z "$left" ] \
    || fail "the commit released as $2 still holds changelog fragments or upgrade notes (${left//$'\n'/, }): they were merged after the release pull request was last brought up to date. release-pr.yml collects them; once it has, merge the release pull request"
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

# Prints why the version $1 cannot be released from this commit, nothing when
# it can. A tag on this very commit that no run made is in nobody's way when it
# counts as the release (release-tags.sh).
taken() {
  local tag="$1" sha="${AFTER:-${GITHUB_SHA:?}}" found state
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
    state="$(bash "$tags_script" is "$tag" "$sha")" || fail "could not read tag ${tag}"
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
  why="$(taken "${TAG:?}")"
  [ -z "$why" ] || fail "$why"
}

ci() {
  local sha="${GITHUB_SHA:?}" deadline line status conclusion url
  deadline=$((SECONDS + ${CI_WAIT_SECONDS:-5400}))
  while :; do
    line="$(gh api "repos/${repo}/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=1" \
      --jq '.workflow_runs[0] | "\(.status) \(.conclusion // "none") \(.html_url)"')" \
      || fail "could not read the ci.yml runs of ${sha}"
    read -r status conclusion url <<<"$line"
    if [ "$status" = completed ]; then
      # ci.yml's main group drops a waiting push run for a newer push's.
      [ "$conclusion" != cancelled ] \
        || fail "ci.yml on ${sha} concluded cancelled: ${url}. A retry releases main's head: start the Images workflow again on main (gh workflow run images.yml --ref main) once that head's push run has passed, and that head has conformance, k8s-smoke, e2e, quickstart, workspace-quota, compose-scenes, otel-ingest, web-e2e, web-snapshots and test-ops evidence of its own (a manual ci.yml run with that only= value on it where its push run ran none)"
      [ "$conclusion" = success ] || fail "ci.yml on ${sha} concluded ${conclusion}: ${url}"
      echo "ci.yml: green (${url})"
      return 0
    fi
    [ "$SECONDS" -lt "$deadline" ] || fail "ci.yml on ${sha} is still ${status:-absent} after ${CI_WAIT_SECONDS:-5400}s"
    sleep "${CI_POLL_SECONDS:-60}"
  done
}

# A retry builds and stages its own images but promotes no main-<12>: that tag
# is the push run's, and a new build of it is refused (image-promote.sh). The
# push run's chain through chart-publish-main is what a release push waits for.
main_chain() {
  local sha="${GITHUB_SHA:?}" id deadline line status conclusion run_status
  case "${EVENT:?}" in
    push) id="${GITHUB_RUN_ID:?}" ;;
    workflow_dispatch)
      id="$(gh api "repos/${repo}/actions/workflows/images.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=1" \
        --jq '.workflow_runs[0].id // empty')" || fail "could not read the Images push runs of ${sha}"
      [ -n "$id" ] || fail "no Images push run of ${sha}"
      ;;
    *) fail "no main chain is read for a ${EVENT} run" ;;
  esac
  deadline=$((SECONDS + ${MAIN_CHAIN_WAIT_SECONDS:-3600}))
  while :; do
    # A retry started right after the merge can find the push run still on
    # its way. Its status is read before its jobs: a run already completed
    # then has final jobs, and one not done there never ran.
    run_status=""
    if [ "$EVENT" = workflow_dispatch ]; then
      run_status="$(gh api "repos/${repo}/actions/runs/${id}" --jq .status)" \
        || fail "could not read Images run ${id}"
    fi
    line="$(gh api --paginate "repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100" \
      --jq '.jobs[] | select(.name == "chart-publish-main") | "\(.status) \(.conclusion // "none")"')" \
      || fail "could not read the jobs of Images run ${id}"
    read -r status conclusion <<<"$line"
    if [ "${status:-}" = completed ]; then
      [ "$conclusion" = success ] \
        || fail "chart-publish-main of Images run ${id} on ${sha} concluded ${conclusion}"
      echo "main chain: chart-publish-main passed in Images run ${id}"
      return 0
    fi
    [ "$run_status" != completed ] \
      || fail "chart-publish-main of the ended Images run ${id} on ${sha} is ${status:-absent}, not completed. A newer push of main may have replaced that run while it waited: start the Images workflow again on main's head (gh workflow run images.yml --ref main) once that head's push run has ended"
    [ "$SECONDS" -lt "$deadline" ] \
      || fail "chart-publish-main of Images run ${id} is still ${status:-absent} after ${MAIN_CHAIN_WAIT_SECONDS:-3600}s"
    sleep "${CI_POLL_SECONDS:-60}"
  done
}

# The engines of ci.yml's conformance matrix; tests/release-auto.test.ts holds
# this list to it.
conformance_engines=(claude_agent_sdk)

conformance() {
  local sha="${GITHUB_SHA:?}" ids id passed engine missing
  # Not a pull_request run: it tests a merge of the head, not this commit.
  ids="$(gh api "repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&status=completed&per_page=100" \
    --jq "[.workflow_runs[] | select(.head_sha == \"${sha}\" and (.event == \"push\" or .event == \"workflow_dispatch\")) | .id] | sort | reverse | .[]")" \
    || fail "could not read the ci.yml runs of ${sha}"
  for id in $ids; do
    passed="$(gh api --paginate "repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100" \
      --jq '.jobs[] | select(.conclusion == "success") | .name')" \
      || fail "could not read the jobs of ci.yml run ${id}"
    missing=""
    for engine in "${conformance_engines[@]}"; do
      grep -qxF "conformance (${engine})" <<<"$passed" || missing="${missing:+${missing}, }${engine}"
    done
    if [ -z "$missing" ]; then
      echo "conformance: passed in ci.yml run ${id}"
      return 0
    fi
    echo "ci.yml run ${id} did not pass conformance on: ${missing}"
  done
  fail "no ci.yml push or manual run of ${sha} passed the conformance suite on every engine; run ci.yml by hand with only=conformance on it"
}

# The pass is the smoke step itself, not the job: a job can end green
# without it. ci.yml's `changes` runs its reuse step only when ci-reuse.sh
# found that same step passed in the PR run of this tree. Every attempt is
# read, as check-agent-sdk-compat-job.sh does: a rerun of another job alone
# leaves an attempt without these jobs. Each job is judged by its newest
# attempt, so a rerun of k8s-smoke that failed is no pass. Pages of 30: a
# jobs page carries every step, and pages of 100 often come back as a 502.
k8s_smoke() {
  local sha="${GITHUB_SHA:?}" ids id lines conclusion passed job both
  ids="$(gh api "repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&status=completed&per_page=100" \
    --jq "[.workflow_runs[] | select(.head_sha == \"${sha}\" and (.event == \"push\" or .event == \"workflow_dispatch\")) | .id] | sort | reverse | .[]")" \
    || fail "could not read the ci.yml runs of ${sha}"
  for id in $ids; do
    lines="$(gh api --paginate "repos/${repo}/actions/runs/${id}/jobs?filter=all&per_page=30" \
      --jq '.jobs[] | select(.name == "k8s-smoke" or .name == "k8s-smoke-levels" or .name == "changes")
        | (if .name == "changes" then "k8s-smoke passed in the reused PR run" else "deploy/kind/smoke.sh" end) as $step
        | "\(.run_attempt) \(.name) \(.conclusion // "none") \(any(.steps[]?; .name == $step and .conclusion == "success"))"')" \
      || fail "could not read the jobs of ci.yml run ${id}"
    both=true
    for job in k8s-smoke k8s-smoke-levels; do
      read -r _ _ conclusion passed <<<"$(awk -v job="$job" '$2 == job' <<<"$lines" | sort -n | tail -n 1)"
      [ "${conclusion:-}" = success ] && [ "${passed:-}" = true ] || both=false
    done
    if [ "$both" = true ]; then
      echo "k8s-smoke: passed in ci.yml run ${id}"
      return 0
    fi
    read -r _ _ conclusion passed <<<"$(awk '$2 == "changes"' <<<"$lines" | sort -n | tail -n 1)"
    if [ "${conclusion:-}" = success ] && [ "${passed:-}" = true ]; then
      echo "k8s-smoke: ci.yml run ${id} reused the pull request run of this tree that passed it"
      return 0
    fi
    echo "ci.yml run ${id} did not pass k8s-smoke"
  done
  fail "no ci.yml push or manual run of ${sha} passed k8s-smoke; run ci.yml by hand with only=k8s-smoke on a ref at ${sha} (gh workflow run ci.yml --ref <main, or a branch at it> -f only=k8s-smoke), then re-run the failed jobs"
}

# The upgrade from the release before: the newest published one that does not
# hold GITHUB_SHA, which is checked out. k8s-upgrade.yml chooses the same and runs
# it on the main push of a release heading; a run still going is waited for
# (K8S_UPGRADE_WAIT_SECONDS, default 1800). The pass is the upgrade step of
# the job named for that release, in its newest attempt.
k8s_upgrade() {
  local sha="${GITHUB_SHA:?}" from deadline runs id status lines conclusion passed going
  from="$(bash "$tags_script" before-head)" || fail "found no release before ${sha} to upgrade from"
  deadline=$((SECONDS + ${K8S_UPGRADE_WAIT_SECONDS:-1800}))
  while :; do
    runs="$(gh api "repos/${repo}/actions/workflows/k8s-upgrade.yml/runs?head_sha=${sha}&per_page=100" \
      --jq "[.workflow_runs[] | select(.head_sha == \"${sha}\")] | sort_by(.id) | reverse | .[] | \"\(.id) \(.status)\"")" \
      || fail "could not read the k8s-upgrade.yml runs of ${sha}"
    going=""
    while read -r id status; do
      [ -n "${id:-}" ] || continue
      if [ "$status" != completed ]; then
        going="$id"
        continue
      fi
      lines="$(gh api --paginate "repos/${repo}/actions/runs/${id}/jobs?filter=all&per_page=30" \
        --jq ".jobs[] | select(.name == \"upgrade from ${from}\")
          | \"\(.run_attempt) \(.conclusion // \"none\") \(any(.steps[]?; .name == \"deploy/kind/upgrade.sh\" and .conclusion == \"success\"))\"")" \
        || fail "could not read the jobs of k8s-upgrade.yml run ${id}"
      read -r _ conclusion passed <<<"$(sort -n <<<"$lines" | tail -n 1)"
      if [ "${conclusion:-}" = success ] && [ "${passed:-}" = true ]; then
        echo "k8s-upgrade: the upgrade from ${from} passed in run ${id}"
        return 0
      fi
      echo "k8s-upgrade.yml run ${id} did not pass the upgrade from ${from}"
    done <<<"$runs"
    if [ -n "$going" ] && [ "$SECONDS" -lt "$deadline" ]; then
      echo "k8s-upgrade.yml run ${going} is still going"
      sleep "${CI_POLL_SECONDS:-60}"
      continue
    fi
    fail "no k8s-upgrade.yml run of ${sha} passed the upgrade from ${from}; run it by hand on a ref at ${sha} (gh workflow run k8s-upgrade.yml --ref <main, or a branch at it> -f from_release=${from}), then re-run the failed jobs"
  done
}

# The suites a release holds its commit to besides conformance and k8s-smoke,
# named by ci.yml's `only` value, and each job of one with the step that runs
# its tests (job<TAB>step); tests/release-auto.test.ts holds them to ci.yml.
release_suites=(e2e quickstart workspace-quota compose-scenes otel-ingest web-e2e web-snapshots test-ops)
suite_jobs() {
  case "$1" in
    e2e)
      for shard in 1 2 3; do
        printf 'e2e (scenario %s/3)\tAlpha path against the compose stack\n' "$shard"
      done
      ;;
    quickstart)
      printf 'quickstart (docs/quickstart.md)\tdocs/quickstart.md\n'
      printf 'quickstart (getting-started/quickstart.mdx)\tgetting-started/quickstart.mdx\n'
      printf 'quickstart (reference/api-guide.mdx)\treference/api-guide.mdx\n'
      ;;
    workspace-quota)
      printf 'workspace-quota\tWorkspace suite against a quota-capable daemon\n'
      ;;
    compose-scenes) printf 'compose-scenes\tScenes against the compose stack\n' ;;
    otel-ingest) printf 'otel-ingest\tTrace ingest against the compose stack\n' ;;
    web-e2e)
      printf 'web-e2e (phone)\tScenes in the browser\n'
      printf 'web-e2e (steady)\tScenes in the browser\n'
      printf 'web-e2e (settings)\tScenes in the browser\n'
      ;;
    web-snapshots) printf 'web-snapshots\tScreens against the baseline\n' ;;
    test-ops) printf 'test-ops\tInstallation scripts against PostgreSQL and LocalStack\n' ;;
    *) fail "no suite '$1': one of ${release_suites[*]}" ;;
  esac
}

# Every job of the suite passed its test step in one ci.yml push or manual run
# of GITHUB_SHA. No pull request run counts: none runs these suites. A main
# push runs each one its plan reaches, reused or not. Each job is judged by
# its newest attempt, read over every attempt as
# k8s_smoke does.
suite() {
  local only="$1" sha="${GITHUB_SHA:?}" want ids id lines job step newest missing
  want="$(suite_jobs "$only")"
  ids="$(gh api "repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&status=completed&per_page=100" \
    --jq "[.workflow_runs[] | select(.head_sha == \"${sha}\" and (.event == \"push\" or .event == \"workflow_dispatch\")) | .id] | sort | reverse | .[]")" \
    || fail "could not read the ci.yml runs of ${sha}"
  for id in $ids; do
    # attempt<TAB>job<TAB>conclusion<TAB>step, a line per passed step and one
    # with no step, so a job none of whose steps passed still has an attempt.
    lines="$(gh api --paginate "repos/${repo}/actions/runs/${id}/jobs?filter=all&per_page=30" \
      --jq '.jobs[] | . as $job
        | ("", ([.steps[]? | select(.conclusion == "success") | .name][]))
        | "\($job.run_attempt // 1)\t\($job.name)\t\($job.conclusion // "none")\t\(.)"')" \
      || fail "could not read the jobs of ci.yml run ${id}"
    missing=""
    while IFS=$'\t' read -r job step; do
      newest="$(awk -F '\t' -v j="$job" '$2 == j && $1 > n { n = $1 } END { print n + 0 }' <<<"$lines")"
      awk -F '\t' -v j="$job" -v s="$step" -v n="$newest" \
        '$1 == n && $2 == j && $3 == "success" && $4 == s { ok = 1 } END { exit !ok }' <<<"$lines" \
        || missing="${missing:+${missing}, }${job}"
    done <<<"$want"
    if [ -z "$missing" ]; then
      echo "${only}: passed in ci.yml run ${id}"
      return 0
    fi
    echo "ci.yml run ${id} did not pass: ${missing}"
  done
  fail "no ci.yml push or manual run of ${sha} passed ${only}; run ci.yml by hand with only=${only} on a ref at ${sha} (gh workflow run ci.yml --ref <main, or a branch at it> -f only=${only})"
}

# All of release_suites, each said; fails naming the ones with no pass.
suites() {
  local only failed=""
  for only in "${release_suites[@]}"; do
    (suite "$only") || failed="${failed:+${failed}, }${only}"
  done
  [ -z "$failed" ] || fail "${GITHUB_SHA} has no pass of: ${failed}"
}

tag() {
  local tag="${TAG:?}" sha="${GITHUB_SHA:?}" run="${GITHUB_RUN_ID:?}" obj peeled message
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

image_version() {
  local version="${GITHUB_SHA:?}" out found
  if [ "${GITHUB_REF:-}" = refs/heads/main ] &&
    { [ "${EVENT:-}" = push ] || [ "${EVENT:-}" = workflow_dispatch ]; }; then
    # Its own process: errexit does not hold inside an `if` condition, and
    # detect's checks rely on it.
    if out="$(GITHUB_OUTPUT="" bash "${BASH_SOURCE[0]}" detect 2>&1)"; then
      found="$(sed -n 's/^release tag: //p' <<<"$out")"
      [ "$found" = none ] || [ -z "$found" ] || version="$found"
    else
      echo "::warning::no release could be read, so the images are built as the commit: ${out//::error::/}" >&2
    fi
  fi
  echo "image version: ${version}"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "version=${version}" >>"$GITHUB_OUTPUT"
  fi
}

case "${1:-}" in
  detect) detect ;;
  image-version) image_version ;;
  ci) ci ;;
  main-chain) main_chain ;;
  conformance) conformance ;;
  k8s-smoke) k8s_smoke ;;
  k8s-upgrade) k8s_upgrade ;;
  suite) suite "${2:-}" ;;
  suites) suites ;;
  person) person ;;
  reviewers) reviewers ;;
  free) free ;;
  tag) tag ;;
  *)
    echo "usage: release-auto.sh detect|ci|main-chain|conformance|k8s-smoke|k8s-upgrade|suite <only>|suites|person|reviewers|free|tag|image-version" >&2
    exit 2
    ;;
esac
