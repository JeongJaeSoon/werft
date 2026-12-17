#!/usr/bin/env bash
# Whether a main push may reuse the pull request CI run that already tested its
# exact tree, instead of running the same suites a second time.
#
# A pull request run tests its head merged into its base as the base was
# then, and its changes job records that tree in a step name
# (`Tested tree <sha>`). A push reuses the run only when the recorded tree is
# the pushed one, file for file. A stacked PR's run tested the merge into
# another branch; a run without the record, or with another tree, is no proof.
# Two cases give the same tree, and both reuse: the head already holds main's
# previous tip, or the run merged the head onto that very tip though the head
# itself sits behind it. Where main moved after the run, the squash adds what
# no run saw, the trees differ, and the push runs everything: that
# combination meets for the first time on main.
#
# Reuse is all or nothing for the static checks and the integration domains,
# which share the plan's flags. helm-chart, k8s-smoke, sdk-pack-smoke and
# ui-pack are judged one by one: a PR plan may leave one out where a main push
# plans it (a release needs the commit, or no path the job builds from
# changed), and then main still runs it.
# The suites no pull request runs are not reused: the conformance suite, which
# ci.yml's `changes` plans for a main push apart from this script, and e2e,
# the executable guides and workspace-quota, which every main push runs as
# its plan says.
# Evidence is the job's own test step having run and passed, not the job's
# conclusion: a skipped plan ends in a green job as well. A run whose domains
# ran only some of their test files (`Test files of the planned domains only
# some`) is never reused.
#
# Prints `key=value` lines for GITHUB_OUTPUT:
#   reused       the URL of the PR run reused, empty when nothing is
#   unit_parts   on a reused web-only plan, the JSON matrix of unit parts the PR
#                run lacked (`[]` when it had them all); empty otherwise
#   helm k8s sdk_pack ui_pack   true when that job's PR result is reused
# and one line on stderr saying why, with the values it rests on (PR number, PR
# run id, PR head sha, the pushed tree and the tree the run recorded). Any doubt
# (a lookup that fails, a push of more than one commit, a PR not found, a tree
# that differs or has no record) prints an empty
# `reused` and exits 0: falling back to the full plan is always safe. A
# malformed input exits 2.
#
# env: GH_REPO (owner/name), GH_TOKEN with actions:read and contents:read,
#      GITHUB_SHA (the pushed commit, checked out), BEFORE_SHA (the push's
#      before), and the plan: TESTS HELM K8S SDK_PACK UI_PACK
#      DOMAINS (JSON array), DOCS_ONLY, and with TESTS=true INTEGRATION_MATRIX
#      (the planned integration-domain matrix, one {domain, name} per job) and,
#      on DOMAINS=["surface"], UNIT_PARTS (the planned unit matrix, one
#      {part, unit} per part). Optional SELECTED_DOMAINS (JSON array): the
#      domains a pull request with this push's diff would run (ci-plan.sh
#      `selected`); empty keeps every planned domain.
set -euo pipefail

: "${GH_REPO:?}" "${GITHUB_SHA:?}"
before=${BEFORE_SHA:-}
for flag in TESTS HELM K8S SDK_PACK UI_PACK DOCS_ONLY; do
  case "${!flag:-}" in
    true | false) ;;
    *) echo "::error::ci-reuse.sh: $flag must be true or false" >&2; exit 2 ;;
  esac
done
domains=${DOMAINS:?}
jq -e 'type == "array" and all(.[]; type == "string")' <<<"$domains" >/dev/null \
  || { echo "::error::ci-reuse.sh: DOMAINS is not a JSON array of names" >&2; exit 2; }
selected=${SELECTED_DOMAINS:-}
if [ -n "$selected" ]; then
  jq -e 'type == "array" and length > 0 and all(.[]; type == "string")' <<<"$selected" >/dev/null 2>&1 \
    || { echo "::error::ci-reuse.sh: SELECTED_DOMAINS is not a JSON array of names" >&2; exit 2; }
fi
# The integration job names this tree plans (integration-jobs.ts matrix).
matrix=${INTEGRATION_MATRIX:-}
if [ "$TESTS" = true ]; then
  jq -e 'type == "array" and length > 0
    and all(.[]; (.domain | type == "string") and (.name | type == "string"))' \
    <<<"$matrix" >/dev/null 2>&1 \
    || { echo "::error::ci-reuse.sh: INTEGRATION_MATRIX is not the planned matrix" >&2; exit 2; }
fi

# The unit parts a web-only push plans (unit-part.ts matrix): the ones the PR
# run lacked come back as `unit_parts`.
if [ "$TESTS" = true ] && [ "$domains" = '["surface"]' ]; then
  jq -e 'type == "array" and length > 0 and all(.[]; (.part | type == "string"))' \
    <<<"${UNIT_PARTS:-}" >/dev/null 2>&1 \
    || { echo "::error::ci-reuse.sh: UNIT_PARTS is not the planned unit matrix" >&2; exit 2; }
fi

number='' pr_head='' run_id='' tested='' pushed_tree=''
# What the decision rests on, for the one line it leaves in the run log.
facts() {
  echo "pr=${number:--} run=${run_id:--} head=${pr_head:--} pushed_tree=${pushed_tree:--} tested_tree=${tested:--}"
}

none() {
  echo "ci-reuse: full plan: $* [$(facts)]" >&2
  printf '%s\n' reused= unit_parts= helm=false k8s=false sdk_pack=false ui_pack=false
  exit 0
}

[ "$DOCS_ONLY" = false ] || none "documentation-only push; nothing heavy to reuse"
[[ "$before" =~ ^[0-9a-f]{40}$ && ! "$before" =~ ^0+$ ]] || none "no previous commit in the push"
parents=$(git rev-list --parents -n 1 HEAD) || none "cannot read the pushed commit"
read -r head parent extra <<<"$parents"
[ "$head" = "$GITHUB_SHA" ] || none "the checkout is not the pushed commit"
[ -n "${parent:-}" ] && [ -z "${extra:-}" ] || none "the pushed commit is not a single-parent commit"
[ "$parent" = "$before" ] || none "the push carries more than one commit"
pushed_tree=$(git rev-parse 'HEAD^{tree}') || none "cannot read the pushed tree"

# The PR GitHub merged as this very commit.
pr=$(gh api "repos/${GH_REPO}/commits/${GITHUB_SHA}/pulls" \
  --jq "[.[] | select(.merge_commit_sha == \"${GITHUB_SHA}\" and .base.ref == \"main\")] | first | if . == null then \"\" else \"\(.number) \(.head.sha) \(.head.ref)\" end") \
  || none "could not look up the pull request"
read -r number pr_head pr_ref <<<"$pr"
[ -n "${number:-}" ] && [ -n "${pr_ref:-}" ] && [[ "${pr_head:-}" =~ ^[0-9a-f]{40}$ ]] || none "no pull request merged as this commit"

# Neither the head's place against main nor its tree says what a run tested (a
# head behind main may have been tested merged onto main's very tip, and a
# stacked run merged another base): only the recorded tree below does.

# The latest successful pull_request run of ci.yml on that head and branch.
# Not `.pull_requests`: GitHub empties it once the PR is merged.
run=$(gh api "repos/${GH_REPO}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${pr_head}&per_page=100" \
  --jq "[.workflow_runs[] | select(.status == \"completed\" and .conclusion == \"success\" and .head_sha == \"${pr_head}\" and .head_branch == \"${pr_ref}\")] | sort_by(.id) | last | if . == null then \"\" else \"\(.id) \(.html_url)\" end") \
  || none "could not list the PR's CI runs"
read -r run_id run_url <<<"$run"
[ -n "${run_id:-}" ] || none "no successful CI run of PR #${number} on ${pr_head::12}"

jobs=$(gh api --paginate "repos/${GH_REPO}/actions/runs/${run_id}/jobs?filter=latest&per_page=100" \
  --jq '.jobs[] | {name, conclusion, steps: [.steps[]? | {name, conclusion}]}' | jq -s .) \
  || none "could not read the jobs of run ${run_id}"

tested=$(jq -r '[.[] | select(.name == "changes")] as $changes
  | [$changes[].steps[] | select(.conclusion == "success"
      and (.name | test("^Tested tree [0-9a-f]{40}$")))] as $records
  | if ($changes | length) == 1 and $changes[0].conclusion == "success"
      and ($records | length) == 1
    then $records[0].name | ltrimstr("Tested tree ") else "" end' <<<"$jobs") \
  || none "could not read the tree run ${run_id} tested"
[ -n "$tested" ] || none "run ${run_id} has no record of the tree it tested"
[ "$tested" = "$pushed_tree" ] \
  || none "run ${run_id} tested tree ${tested::12}, not this push's tree ${pushed_tree::12}"

# A PR run whose domains ran only the test files its changed paths reach is no
# proof for main: main runs every file, the net for what that selection missed.
test_files=$(jq -r '[.[] | select(.name == "changes")] as $changes
  | [$changes[].steps[] | select(.conclusion == "success"
      and (.name | startswith("Test files of the planned domains ")))] as $records
  | if ($changes | length) == 1 and ($records | length) == 1
    then $records[0].name | ltrimstr("Test files of the planned domains ") else "" end' <<<"$jobs") \
  || none "could not read which test files run ${run_id} ran"
[ "$test_files" = all ] || none "run ${run_id} ran only some test files of its domains"

# The domains the PR run must have passed: every domain this push plans, or
# the narrower set the PR plan chose from its diff when this push's own diff
# chooses that very set (SELECTED_DOMAINS). A domain neither chose is outside
# both plans, as for the PR's required checks. A web-only choice is left
# out: its unit parts follow the plan's own matrix.
judged=$domains
narrowed=
recorded=$(jq -r '[.[] | select(.name == "changes")] as $changes
  | [$changes[].steps[] | select(.conclusion == "success"
      and (.name | startswith("Planned domains ")))] as $records
  | if ($changes | length) == 1 and ($records | length) == 1
    then $records[0].name | ltrimstr("Planned domains ") else "" end' <<<"$jobs") || recorded=
if [ "$TESTS" = true ] && [ -n "$selected" ] && [ "$selected" != '["surface"]' ] \
  && [ "$domains" != '["surface"]' ] \
  && jq -e --argjson selected "$selected" --argjson domains "$domains" '
    (type == "array" and all(.[]; type == "string")) and (sort == ($selected | sort))
    and all(.[]; . as $d | $domains | index($d) != null)' <<<"$recorded" >/dev/null 2>&1; then
  judged=$selected
  narrowed=$selected
fi

# step_passed JOB STEP: that job's latest attempt ran STEP and it passed.
step_passed() {
  jq -e --arg job "$1" --arg step "$2" '
    [.[] | select(.name == $job)] | length == 1 and
    (.[0].conclusion == "success") and
    ([.[0].steps[] | select(.name == $step)] | length == 1 and .[0].conclusion == "success")
  ' <<<"$jobs" >/dev/null
}
# domain_passed DOMAIN: the PR run's jobs of that domain are exactly the ones
# this tree's matrix names for it (`integration (db)`, or every shard
# `integration (db 1/3)` … `(db 3/3)`), and each ran its tests and passed.
domain_passed() {
  jq -e --arg domain "$1" --argjson matrix "$matrix" '
    ([$matrix[] | select(.domain == $domain) | "integration (\(.name))"] | sort) as $want
    | [.[] | select(.name == "integration (\($domain))"
      or (.name | startswith("integration (\($domain) ")))] as $jobs
    | ($want | length) > 0
    and ($jobs | map(.name) | sort) == $want
    and all($jobs[]; .conclusion == "success"
      and ([.steps[] | select(.name == "Tests of this domain")] | length == 1
        and .[0].conclusion == "success"))
  ' <<<"$jobs" >/dev/null
}
job_passed() {
  jq -e --arg job "$1" '[.[] | select(.name == $job)] | length == 1 and .[0].conclusion == "success"' \
    <<<"$jobs" >/dev/null
}

core=true
unit_parts=
missing=
need() { "$@" || { core=false; missing="${missing:+$missing, }${*:2}"; }; }
# Typecheck and lint: the push skips its own static job on reuse.
need job_passed "check (static)"
if [ "$TESTS" = true ]; then
  while IFS= read -r domain; do
    domain_passed "$domain" || { core=false; missing="${missing:+$missing, }integration (${domain})"; }
  done < <(jq -r '.[]' <<<"$judged")
  # A web-only plan runs the other unit tests as `check (<part>)` shards. The
  # PR run narrowed them to the parts its changed paths reach, and a push plans
  # every part: the parts it had are reused (each must have passed), and the
  # push runs the ones it lacked, which no run has tested.
  if [ "$domains" = '["surface"]' ]; then
    parts=$(jq -r '[.[] | select((.name | startswith("check (")) and .name != "check (static)") | .name] | .[]' <<<"$jobs")
    [ -n "$parts" ] || { core=false; missing="${missing:+$missing, }check (<part>)"; }
    while IFS= read -r part; do
      [ -n "$part" ] && need step_passed "$part" "Tests of this part"
    done <<<"$parts"
    unit_parts=$(jq -c --argjson jobs "$jobs" '
      [.[] | select("check (\(.part))" as $name
        | [$jobs[] | select(.name == $name)] | length == 0)]' <<<"$UNIT_PARTS")
  fi
fi
[ "$core" = true ] || none "PR #${number}'s run ${run_id} did not run and pass: ${missing}"

helm=false k8s=false sdk_pack=false ui_pack=false
[ "$HELM" = true ] && step_passed helm-chart kubeconform && helm=true
[ "$K8S" = true ] && step_passed k8s-smoke deploy/kind/smoke.sh && k8s=true
[ "$SDK_PACK" = true ] && step_passed sdk-pack-smoke "Install, type-check and run the sample in an empty project" && sdk_pack=true
[ "$UI_PACK" = true ] && step_passed ui-pack "Install, type-check, build and render in an empty app" && ui_pack=true

echo "ci-reuse: PR #${number} run ${run_id} tested this tree; reusing it (domains=${narrowed:-all planned} helm=${helm} k8s=${k8s} sdk_pack=${sdk_pack} ui_pack=${ui_pack}) [$(facts)]" >&2
printf '%s\n' "reused=${run_url}" "unit_parts=${unit_parts}" "helm=${helm}" "k8s=${k8s}" "sdk_pack=${sdk_pack}" "ui_pack=${ui_pack}"
