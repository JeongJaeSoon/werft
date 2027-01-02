#!/usr/bin/env bash
# What main-rehearsal.yml asks GitHub, one subcommand each:
#
#   images  which images the rehearsal of GITHUB_SHA runs on, to GITHUB_OUTPUT:
#             images=published, run=<id>  the ones that Images run published
#             images=checkout             builds of the checkout: a branch's commit
#             images=none                 nothing to rehearse: main has gone on
#                                         before the images of this commit were
#                                         built, or it makes none
#           On main it waits for the Images push run of the commit.
#   ci      whether the rehearsal runs ci.yml's check and integration itself
#           (rest=true): no push run of GITHUB_SHA ended with them. One that
#           failed fails this.
#   passed  every job of the rehearsal GITHUB_RUN_ID passed, by the step that
#           tests. REST=true: with check and integration of its own.
#   find    the newest commit of main whose rehearsal passed, from this checkout
#           back to the last one that changed CHANGELOG.md: an older one still
#           has the entries a release pull request collected. Prints
#           `<commit> <rehearsal run>`, or nothing
#   of <commit>  the newest rehearsal of that commit that passed
#
# env: GH_REPO, GH_TOKEN (actions: read), GITHUB_SHA; IMAGES_WAIT_SECONDS and
# CI_WAIT_SECONDS (default 5400 each), POLL_SECONDS (default 60).
set -euo pipefail

repo="${GH_REPO:?}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
poll="${POLL_SECONDS:-60}"

fail() {
  echo "::error::$*" >&2
  exit 1
}

output() {
  echo "$1"
  echo "$1" >>"${GITHUB_OUTPUT:-/dev/null}"
}

# push_run <workflow file>: `<id> <status> <conclusion>` of the newest push run
# of GITHUB_SHA on main, nothing without one.
push_run() {
  gh api "repos/${repo}/actions/workflows/$1/runs?event=push&branch=main&head_sha=${GITHUB_SHA:?}&per_page=1" \
    --jq '.workflow_runs[] | "\(.id) \(.status) \(.conclusion // "none")"' \
    || fail "could not read the $1 runs of ${GITHUB_SHA}"
}

# The jobs of the Images push run that a release of the commit rests on:
# its images have their tags, and what was pushed says the commit.
image_jobs=(promote-main release-asserts)

images() {
  local found id status conclusion jobs job state left deadline
  deadline=$((SECONDS + ${IMAGES_WAIT_SECONDS:-5400}))
  while :; do
    found="$(push_run images.yml)"
    read -r id status conclusion <<<"$found" || true
    if [ -z "$found" ] && [ "${GITHUB_REF:-}" != refs/heads/main ]; then
      output images=checkout
      return 0
    fi
    if [ -n "$found" ]; then
      # The run's status was read before its jobs: a run completed then has
      # its final ones.
      jobs="$(gh api --paginate "repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100" \
        --jq '.jobs[] | "\(.name) \(.conclusion // "none")"')" || fail "could not read the jobs of Images run ${id}"
      left=""
      for job in "${image_jobs[@]}"; do
        state="$(awk -v job="$job" '$1 == job { print $2 }' <<<"$jobs")"
        [ "$state" = success ] || left="${left:+${left}, }${job} ${state:-absent}"
      done
      if [ -z "$left" ]; then
        output images=published
        output "run=${id}"
        return 0
      fi
      if [ "$status" = completed ]; then
        case "$conclusion" in
          cancelled | success)
            echo "::notice::Images run ${id} published nothing of ${GITHUB_SHA} (${conclusion}): a newer commit is rehearsed"
            output images=none
            return 0
            ;;
        esac
        fail "Images run ${id} of ${GITHUB_SHA} ended ${conclusion}: ${left}"
      fi
    fi
    [ "$SECONDS" -lt "$deadline" ] || fail "the images of ${GITHUB_SHA} are not there after ${IMAGES_WAIT_SECONDS:-5400}s: ${left:-no Images push run}"
    sleep "$poll"
  done
}

ci() {
  local found id status conclusion deadline
  deadline=$((SECONDS + ${CI_WAIT_SECONDS:-5400}))
  while :; do
    found="$(push_run ci.yml)"
    read -r id status conclusion <<<"$found" || true
    if [ -z "$found" ] && [ "${GITHUB_REF:-}" != refs/heads/main ]; then
      output rest=true
      return 0
    fi
    if [ "${status:-}" = completed ]; then
      case "$conclusion" in
        success) output rest=false ;;
        # ci.yml's main group drops a waiting push run for a newer push's.
        cancelled) output rest=true ;;
        *) fail "ci.yml run ${id} of ${GITHUB_SHA} ended ${conclusion}" ;;
      esac
      return 0
    fi
    [ "$SECONDS" -lt "$deadline" ] || fail "ci.yml of ${GITHUB_SHA} is still ${status:-absent} after ${CI_WAIT_SECONDS:-5400}s"
    sleep "$poll"
  done
}

# Every job a pass needs with the step that does its work: a job can end green
# without it. job<TAB>step, by the name the called workflow gives the job.
# tests/main-rehearsal.test.ts holds the list to the workflows.
wanted() {
  local from shard job
  from="$("$root/scripts/lib/release-tags.sh" before-head)" || fail "found no release before ${GITHUB_SHA:?} to upgrade from"
  printf 'images\tThe images of this commit\n'
  printf 'sources\tsnapshot.debian.org holds what the images list\n'
  printf 'package\tInstall the package on kind\n'
  printf 'compat (%s, claude_agent_sdk)\tOld release, new schema, new proxy, new control-host\n' "$from"
  printf 'upgrade from %s\tdeploy/kind/upgrade.sh\n' "$from"
  printf 'upgrade\tdeploy/kind/upgrade.sh\n'
  printf 'compose upgrade from %s\ttests/test-ops-runtime/upgrade.sh\n' "$from"
  printf 'conformance (claude_agent_sdk)\tConformance suite against the compose stack\n'
  for job in k8s-smoke k8s-smoke-levels; do printf '%s\tdeploy/kind/smoke.sh\n' "$job"; done
  for shard in 1 2 3; do printf 'e2e (scenario %s/3)\tAlpha path against the compose stack\n' "$shard"; done
  for job in docs/quickstart.md getting-started/quickstart.mdx reference/api-guide.mdx; do
    printf 'quickstart (%s)\t%s\n' "$job" "$job"
  done
  printf 'workspace-quota\tWorkspace suite against a quota-capable daemon\n'
  printf 'compose-scenes\tScenes against the compose stack\n'
  printf 'otel-ingest\tTrace ingest against the compose stack\n'
  for job in phone steady settings; do printf 'web-e2e (%s)\tScenes in the browser\n' "$job"; done
  printf 'web-snapshots\tScreens against the baseline\n'
  printf 'test-ops\tInstallation scripts against PostgreSQL and LocalStack\n'
  printf 'release-docs\tRepository policy and documentation tests\n'
  if [ "${REST:-}" = true ]; then
    printf 'check\t\n'
    printf 'integration\t\n'
  else
    printf "ci\tci.yml's push run of this commit\n"
  fi
}

# Every attempt is read: a rerun of one job alone leaves an attempt without the
# others. Each job is judged by its newest, so a rerun that failed is no pass.
# Pages of 30: a jobs page carries every step, and pages of 100 often come back
# as a 502.
passed() {
  local id="${GITHUB_RUN_ID:?}" lines table job step missing=""
  table="$(wanted)"
  lines="$(gh api --paginate "repos/${repo}/actions/runs/${id}/jobs?filter=all&per_page=30" \
    --jq '.jobs[] | . as $job
      | ("", ([.steps[]? | select(.conclusion == "success") | .name][]))
      | "\($job.run_attempt // 1)\t\($job.name | sub("^.* / "; ""))\t\($job.conclusion // "none")\t\(.)"')" \
    || fail "could not read the jobs of run ${id}"
  while IFS=$'\t' read -r job step; do
    awk -F '\t' -v j="$job" -v s="$step" '
      $2 == j && $1 + 0 > n { n = $1 + 0; ok = 0 }
      $2 == j && $1 + 0 == n && $3 == "success" && $4 == s { ok = 1 }
      END { exit !ok }' <<<"$lines" || missing="${missing:+${missing}, }${job}"
  done <<<"$table"
  [ -z "$missing" ] || fail "${GITHUB_SHA} has no pass of: ${missing}"
  echo "${GITHUB_SHA} passed the rehearsal: $(wc -l <<<"$table" | tr -d ' ') jobs"
}

# The run's own verdict, `passed` above, is a job of it.
rehearsal_of() {
  local commit="$1" ids id state
  ids="$(gh api "repos/${repo}/actions/workflows/main-rehearsal.yml/runs?branch=main&head_sha=${commit}&status=completed&per_page=100" \
    --jq '[.workflow_runs[].id] | sort | reverse | .[]')" || fail "could not read the rehearsals of ${commit}"
  for id in $ids; do
    state="$(gh api --paginate "repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100" \
      --jq '.jobs[] | select(.name == "passed") | .conclusion')" || fail "could not read the jobs of rehearsal ${id}"
    [ "$state" != success ] || { echo "$id"; return 0; }
  done
}

of() {
  local id
  id="$(rehearsal_of "${1:?}")"
  [ -n "$id" ] || fail "no rehearsal of $1 passed. Run it with: gh workflow run main-rehearsal.yml --ref <a branch at it, or main>, or re-run the one of its push"
  echo "$id"
}

find() {
  local newest last commit id passes
  newest="$(git rev-parse HEAD)"
  last="$(git log -1 --format=%H "$newest" -- CHANGELOG.md)"
  [ -n "$last" ] || fail "no commit up to ${newest} has CHANGELOG.md"
  passes="$(gh api --paginate "repos/${repo}/actions/workflows/main-rehearsal.yml/runs?branch=main&status=success&per_page=100&created=%3E%3D$(TZ=UTC0 git log -1 --date=format-local:%Y-%m-%d --format=%cd "$last")" \
    --jq '.workflow_runs[].head_sha')" || fail "could not read the rehearsals"
  for commit in $(git rev-list --first-parent "${last}..${newest}") "$last"; do
    grep -qxF "$commit" <<<"$passes" || continue
    id="$(rehearsal_of "$commit")"
    [ -n "$id" ] || continue
    echo "$commit $id"
    return 0
  done
}

case "${1:-}" in
  images | ci | passed | find) "$1" ;;
  of) of "${2:-}" ;;
  *)
    echo "usage: main-rehearsal.sh images | ci | passed | find | of <commit>" >&2
    exit 2
    ;;
esac
