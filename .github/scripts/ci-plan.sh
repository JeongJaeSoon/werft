#!/usr/bin/env bash
set -euo pipefail

# Every domain of .github/integration-domains.yml, in its order;
# tests/ci-plan.test.ts holds this list to that file.
all_domains='["db","sessions","api","surface","storage","docker","egress","worker","policy"]'

tests=true
product=true
ui_pack=true
compose_scenes=true
web_e2e=true
test_ops=true
otel=true
site=true
quickstart=true
docs_only=false
# A pull request of code and docs pages together: docs-checks runs the tests
# that read the pages (unit-part.ts docs --pages), which no domain or unit part
# selected by the code paths alone reaches.
docs_pages=false
helm=true
k8s=true
k8s_levels=true
domains=$all_domains
selected=
# The test files a pull request runs in place of whole domains (select-observe.ts
# narrowedFiles); empty runs each planned domain whole.
files=
# A pull request that runs everything for a CI file or a root config: the
# domains select-observe.ts select gives the rest of its changes. Shown only
# (the step summary and a step name); no plan value reads it.
observed=
count=0

# A changelog fragment or an upgrade note, which a release pull request moves
# into CHANGELOG.md and the upgrade pages. The release lookup reads
# CHANGELOG.md, which stays outside the prose list.
# A deleted fragment is not one: deleting the last fragment left behind can
# make main's head releasable, and a retry needs that push's image chain,
# which images.yml skips for prose.
is_fragment_path() {
  case "$1" in
    changelog.d/*/*) return 1 ;;
    changelog.d/?*.md | apps/docs/content/upgrade.d/*.mdx) [ -e "$1" ] ;;
    *) return 1 ;;
  esac
}

# Paths that only carry prose or repository metadata. THIRD_PARTY_NOTICES.md is
# generated from the lockfile, so it is not prose. Everything under .claude
# counts: the verify skill's scripts, which workflows and tests run, live in
# scripts/verify.
is_doc_path() {
  is_fragment_path "$1" && return 0
  case "$1" in
    THIRD_PARTY_NOTICES.md | CHANGELOG.md | apps/docs/content/upgrade.d/*) return 1 ;;
    README.md) return 0 ;;
    docs/*.md | apps/docs/content/*.mdx) return 0 ;;
    .claude/* | .github/ISSUE_TEMPLATE/*) return 0 ;;
    .github/*/*) return 1 ;;
    .github/*.md) return 0 ;;
    */*) return 1 ;;
    *.md) return 0 ;;
    *) return 1 ;;
  esac
}

# Paths k8s-smoke (deploy/kind) builds, deploys or runs beyond the app code
# quickstart and e2e already run: the chart and the kind scripts, the
# execution backends and the scheduler that drive worker Pods, the stand-ins
# up.sh mounts, the images and their lockfile, and this plan and job.
is_k8s_path() {
  case "$1" in
    deploy/* | packages/adapters/execution/* | apps/control-host/src/scheduler/* | \
      packages/platform/src/scheduler/* | packages/platform/src/testing/execution-backend-contract.ts | \
      packages/testkit/src/fakes/github-main.ts | packages/testkit/src/fakes/anthropic-main.ts | \
      packages/testkit/src/fakes/anthropic.ts | packages/testkit/src/fakes/scripted-messages.ts | \
      packages/testkit/src/fakes/request-log.ts | packages/testkit/src/fakes/latency.ts | \
      packages/testkit/src/fakes/bucket.ts | \
      infra/localstack/* | Dockerfile* | */Dockerfile* | .dockerignore | bun.lock | scripts/bun-install.sh | \
      .github/workflows/ci.yml | .github/scripts/ci-plan.sh | \
      .github/scripts/assert-no-docker-hub-images.sh | .github/actions/*) return 0 ;;
    *) return 1 ;;
  esac
}

# k8s-smoke-levels: the chart and what installs it, the isolation check and its
# hooks, the Kubernetes backend and the scheduler that drives it, and what
# decides the isolation level a worker gets. The rest of is_k8s_path is
# k8s-smoke's alone; a break from there is found by daily-suites.yml or the
# release's own push.
is_k8s_levels_path() {
  case "$1" in
    *.test.ts | *.md | */testing/*) return 1 ;;
    deploy/helm/werft/* | deploy/kind/smoke.sh | deploy/kind/up.sh | deploy/kind/lib.sh | \
      deploy/kind/deps*.yaml | deploy/kind/values*.yaml | packages/adapters/execution/kubernetes/* | \
      apps/control-host/src/*isolation* | apps/control-host/src/cli/kube-request.ts | \
      apps/control-host/src/scheduler/* | packages/platform/src/scheduler/* | \
      packages/platform/src/agents/security-level.ts | packages/contracts/src/*isolation* | \
      packages/db/src/scheduler/*isolation*) return 0 ;;
    *) return 1 ;;
  esac
}

# What every conditional job below is also built from, or a path nobody has
# sorted: this plan and the reuse of its runs, ci.yml and the actions,
# the lockfile, every workspace manifest and scripts/bun-install.sh (each
# job's `bun install --frozen-lockfile` reads them all), root files other than prose, and any
# top-level directory the lists below and the plan above do not know.
# Another workflow's file is none of it: the jobs are ci.yml's, nothing they
# run reads one, and .dockerignore keeps .github out of the images.
is_ci_core_path() {
  is_fragment_path "$1" && return 1
  case "$1" in
    .github/workflows/ci.yml | .github/scripts/ci-plan.sh | .github/scripts/ci-reuse.sh | \
      .github/actions/* | bun.lock | scripts/bun-install.sh | package.json | */package.json) return 0 ;;
    apps/* | packages/* | tests/* | docs/* | deploy/* | scripts/* | infra/* | .github/* | .claude/*) return 1 ;;
    */*) return 0 ;;
    *.md) return 1 ;;
    *) return 0 ;;
  esac
}

# What the files git does not hold are made from (scripts/generate-api.ts
# INPUTS): a change to one counts as a change to them. bun.lock is not here: it
# plans everything.
is_api_source_path() {
  case "$1" in
    *.test.ts) return 1 ;;
    scripts/generate-api.ts | apps/control-host/scripts/generate-openapi.ts | \
      packages/client/scripts/generate-api.ts | apps/control-host/src/api/openapi.ts | \
      apps/control-host/src/api/openapi-docs.ts | apps/control-host/src/api/definitions/* | \
      packages/contracts/src/* | packages/system/src/canonical-json.ts) return 0 ;;
    *) return 1 ;;
  esac
}
# What each conditional job builds, imports or reads. tests/ci-plan.test.ts
# follows the imports and relative path strings of each job's own files and
# fails on any it reaches that its list here does not name.
# docs and pages: the docs site, the UI library it styles with, the API
# reference it embeds, and the fixtures its export check reads.
is_site_path() {
  is_ci_core_path "$1" && return 0
  case "$1" in
    apps/docs/* | packages/ui/* | docs/openapi.json | docs/api/* | \
      scripts/check-docs-self-hosting-export.ts | scripts/pages-site.sh | \
      tests/fixtures/self-hosting-* | assets/branding/favicon/*) return 0 ;;
    *) return 1 ;;
  esac
}
# helm-chart: the chart and render-check.ts with what it imports and reads.
is_helm_path() {
  is_ci_core_path "$1" && return 0
  case "$1" in
    deploy/helm/* | scripts/fetch-pinned.ts | .github/scripts/chart-* | \
      packages/runtime-core/src/image-runtime.ts | packages/runtime-core/src/checkpoint-manifest.ts | \
      packages/runtime-core/src/commit-attribution.ts | \
      packages/adapters/execution/kubernetes/src/testing/runtime-class-names.ts | \
      packages/testkit/src/fakes/kube-api.ts | \
      apps/control-host/src/api/shutdown.ts | apps/control-host/src/api/deadline.ts | \
      apps/egress-proxy/src/drain-limits.ts | \
      infra/localstack/init/* | deploy/kind/deps.yaml | LICENSE-FREEE.md) return 0 ;;
    *) return 1 ;;
  esac
}
# ui-pack: packages/ui, packed with the repository's licence.
is_ui_pack_path() {
  is_ci_core_path "$1" && return 0
  case "$1" in
    packages/ui/* | scripts/ui-pack-smoke.ts | scripts/verify/browser-path.mjs | LICENSE | LICENSE-FREEE.md) return 0 ;;
    *) return 1 ;;
  esac
}
# compose-scenes: the code its scenes guard, not all the stack is built from.
# In order: the proxy and what decides an address is private; what saves a
# workspace and restores it, in the worker and on the server, and the pause and
# resume that ask for it; what starts and stops the containers; the stack's
# files, its teardown and the scenes. The core paths are not here, nor is the
# rest of the server: a break from there is found by daily-suites.yml or the
# release's own push, not by the pull request.
is_compose_scenes_path() {
  case "$1" in
    *.test.ts | *.md | */testing/* | */test-support/* | \
      apps/worker/src/conversation/* | apps/worker/src/telemetry/*) return 1 ;;
    apps/egress-proxy/* | packages/system/src/ip-address.ts | packages/system/src/entry-rules.ts | \
      packages/system/src/upstream-http.ts) return 0 ;;
    apps/worker/* | packages/storage/src/* | packages/*/src/checkpoints/* | \
      packages/runtime-core/src/checkpoint* | packages/runtime-core/src/workspace* | \
      packages/runtime-core/src/git-* | packages/runtime-core/src/transcript-store.ts | \
      packages/runtime-core/src/restore-refusal.ts | packages/runtime-core/src/worker-gateway-client.ts | \
      packages/system/src/disk-room.ts | packages/system/src/git-process.ts | \
      packages/platform/src/workers/worker-gateway* | packages/platform/src/workers/*checkpoint* | \
      packages/platform/src/workers/restor* | packages/platform/src/workers/pending-control-wire.ts | \
      packages/platform/src/workers/finalize-answer.ts | packages/platform/src/workers/egress-tokens.ts | \
      packages/db/src/sessions/worker-unit-of-work.ts | \
      packages/db/src/sessions/pause-* | packages/db/src/sessions/resume-control.ts | \
      packages/db/src/sessions/pending-control.ts | packages/db/src/sessions/*checkpoint* | \
      packages/db/src/sessions/restore-* | packages/db/src/sessions/saved-point.ts | \
      packages/db/src/sessions/workspace-volume.ts) return 0 ;;
    apps/control-host/src/scheduler/* | packages/platform/src/scheduler/* | packages/db/src/scheduler/* | \
      packages/adapters/execution/local-docker/*) return 0 ;;
    infra/compose*.yml | apps/control-host/Dockerfile | scripts/verify/teardown* | scripts/verify/down.sh | \
      scripts/verify/rm-volumes.sh | tests/compose-scenes/* | tests/conformance/docker.ts | tests/e2e/run.sh | \
      tests/e2e/client.ts | tests/e2e/compose*.yml) return 0 ;;
    *) return 1 ;;
  esac
}
# web-e2e and web-snapshots: the screens' own files and the scenes. Not all
# they are built from: neither the core paths nor packages/client, contracts,
# core and system are here. A break from there is found by daily-suites.yml or
# the release's own push, not by the pull request.
is_web_path() {
  case "$1" in
    apps/web/* | packages/ui/* | packages/react/* | tests/web-e2e/* | \
      tests/web-snapshots/* | scripts/verify/browser-path.mjs | assets/branding/favicon/* | \
      tests/support/run-end.ts | .github/scripts/temp-left.ts) return 0 ;;
    *) return 1 ;;
  esac
}
# test-ops: scripts/test-ops.sh, the scripts and settings it runs or reads, and
# the suite with what it imports itself. The core paths and the packages those
# load are not here: a break from there is found by daily-suites.yml or the
# release's own push, not by the pull request.
is_test_ops_path() {
  case "$1" in
    scripts/test-ops.sh | scripts/verify-restore.sh | scripts/backup.sh | scripts/restore.sh | \
      scripts/lib/backup-lib.sh | scripts/lib/test-ops.ts | scripts/lib/checkpoint-pins*.ts | \
      scripts/lib/object-store-cli.ts | scripts/lib/verify-rows.ts | scripts/lib/read-objects.ts | \
      scripts/lib/upgrade-migrations.ts | scripts/lib/database-login.ts | \
      infra/compose*.yml | infra/localstack/init/* | infra/s3/* | infra/test-ops.* | \
      apps/control-host/src/api/checkpoints.ts | apps/control-host/src/api/catalog-config.ts | \
      apps/control-host/src/installation-profile.ts | \
      tests/test-ops.test.ts | tests/compose-layers.ts | tests/fixtures/localstack-recreated.ts | \
      tests/fixtures/settings/real-model.json) return 0 ;;
    *) return 1 ;;
  esac
}
# What a main push also runs the kind jobs for (k8s-smoke, and chart-main in
# images.yml): the rest of what the published images and chart are made of.
# A pull request's selection stays is_k8s_path.
is_publish_path() {
  case "$1" in
    .github/workflows/images.yml | .github/scripts/chart-* | .github/scripts/image-*.sh | \
      .github/scripts/release-auto.sh | \
      scripts/k8s-api.sh | scripts/lib/* | scripts/image-prune.sh | scripts/fetch-pinned.ts | \
      scripts/server-commands.txt | package.json | */package.json | bunfig.toml | tsconfig.base.json | \
      packages/adapters/runtimes/registry/* | packages/runtime-core/src/image-runtime.ts | \
      apps/worker/src/image-runtime.ts | apps/worker/git-hooks/* | \
      apps/worker/managed-settings.json | \
      THIRD_PARTY_NOTICES.md | scripts/third-party-notices.ts | scripts/image-packages.ts | \
      packages/testkit/src/seed-credentials-main.ts | packages/testkit/src/fakes/github.ts | \
      packages/testkit/src/git-http.ts | apps/control-host/src/cli/settings.ts | \
      tests/e2e/owner-cookie.ts | tests/e2e/client.ts | tests/fixtures/settings/*-model.json) return 0 ;;
    *) return 1 ;;
  esac
}

# Whether a release needs this main commit: the push adds a version heading to
# CHANGELOG.md, or the top version has neither tag nor Release yet (a manual
# retry releases the main head and reads that commit's push runs). An answer
# release-auto.sh cannot give counts as yes.
release_pending() {
  local kind found head
  head=$(git rev-parse HEAD)
  for kind in push workflow_dispatch; do
    found=$(EVENT=$kind BEFORE="$base" AFTER="$head" GITHUB_OUTPUT=/dev/null \
      bash "$(dirname "${BASH_SOURCE[0]}")/release-auto.sh" detect) || return 0
    [ "${found##*$'\n'}" = "release tag: none" ] || return 0
  done
  return 1
}

event=${GITHUB_EVENT_NAME:-}
base=
if [ "$event" = pull_request ] && [ "${BASE_REF:-}" = main ]; then
  base="${BASE_SHA:?BASE_SHA is required for a pull request}"
elif [ "$event" = push ] && [ "${GITHUB_REF:-}" = refs/heads/main ]; then
  base=${BEFORE_SHA:-}
  # A new branch or a missing event range must keep full validation.
  [ "$base" != 0000000000000000000000000000000000000000 ] || base=
elif [ "$event" = workflow_dispatch ] && [ "${PLAN_BRANCH:-}" = true ]; then
  # A manual run of a branch, planned as its pull request would be: from the
  # commit where the branch left main.
  base=$(gh api "repos/${GH_REPO:?}/compare/main...$(git rev-parse HEAD)" \
    --jq .merge_base_commit.sha) || base=unknown
fi

# A base that cannot be read fails a pull request; a main push and a manual run
# keep the full plan instead, so nothing is left out without a reason.
unreadable() {
  echo "::error::$1" >&2
  [ "$event" != pull_request ] || exit 1
  base=
}
# A depth would make a full clone shallow, and with it every worktree of it.
fetch_commit() {
  local depth=()
  [ "$(git rev-parse --is-shallow-repository)" = false ] || depth=(--depth=1)
  git fetch --no-tags ${depth[@]+"${depth[@]}"} origin "$1"
}
if [ -n "$base" ] && [[ ! "$base" =~ ^[0-9a-f]{40}$ ]]; then
  unreadable "invalid event base SHA"
fi
if [ -n "$base" ] && ! fetch_commit "$base"; then
  unreadable "cannot fetch the event base"
fi

# A pull request's base.sha stays at the main it was opened on, while GitHub
# merges every push onto the main of that moment. Diffing the stale base
# against that merge can hide a path main changed and the PR changed back, so
# only the merge's own first parent may stand in for it: when the checkout is
# GitHub's two-parent merge of this very head (HEAD^2 = the event's head SHA),
# HEAD^1 is the main this run tests against.
if [ -n "$base" ] && [ "$event" = pull_request ]; then
  first_parent=$(git rev-parse --verify -q 'HEAD^1' || true)
  second_parent=$(git rev-parse --verify -q 'HEAD^2' || true)
  third_parent=$(git rev-parse --verify -q 'HEAD^3' || true)
  echo "Merge parents: HEAD^1=${first_parent:-none} HEAD^2=${second_parent:-none} head=${HEAD_SHA:-none} event base=$base"
  if [ -n "$first_parent" ] && [ -n "$second_parent" ] && [ -z "$third_parent" ] &&
    [ "$second_parent" = "${HEAD_SHA:-}" ]; then
    base=$first_parent
  fi
fi

diff_base=
if [ -n "$base" ]; then
  checkout_base=$(git rev-parse --verify 'HEAD^1' 2>/dev/null || true)
  if [ "$event" != pull_request ] || [ "$base" = "$checkout_base" ]; then
    diff_base=$base
    [ "$event" != workflow_dispatch ] || event=pull_request
    paths="${RUNNER_TEMP:?}/ci-paths"
    git diff --name-only --no-renames -z "$base" HEAD >"$paths"
    while IFS= read -r -d '' path; do
      if is_api_source_path "$path"; then
        printf '%s\0' docs/openapi.json packages/client/src/schema.gen.ts \
          packages/core/src/schemas/responses.gen.ts >>"$paths"
        break
      fi
    done <"$paths"
    # The same list without prose: what selects the integration domains.
    code_paths="${RUNNER_TEMP}/ci-code-paths"
    : >"$code_paths"
    docs_only=true
    guide=false
    docs_content=false
    site=false
    # The web console: nothing else imports it, and the only test that reads
    # its files needs no service, so `check` covers it.
    # apps/egress-proxy looks like a leaf too, but service-backed tests import
    # it. Any path outside these and the prose list is shared or unknown, and
    # keeps the full plan.
    shared=false
    k8s_path=false
    site_path=false
    helm_path=false
    ui_pack_path=false
    compose_path=false
    web_path=false
    test_ops_path=false
    levels_path=false
    while IFS= read -r -d '' path; do
      count=$((count + 1))
      # A pull request that only edits CHANGELOG.md takes the docs-only plan; a
      # main push keeps the full plan, since a new release heading starts one.
      if ! is_doc_path "$path" && ! { [ "$event" = pull_request ] && [ "$path" = CHANGELOG.md ]; }; then
        docs_only=false
      fi
      case "$path" in
        apps/docs/content/*) site=true docs_content=true ;;
      esac
      case "$path" in
        docs/quickstart.md | apps/docs/content/docs/getting-started/quickstart.mdx | apps/docs/content/docs/reference/api-guide.mdx) guide=true ;;
      esac
      if ! is_doc_path "$path"; then
        printf '%s\0' "$path" >>"$code_paths"
        case "$path" in
          apps/web/*) ;;
          *) shared=true ;;
        esac
      fi
      is_site_path "$path" && site_path=true
      is_helm_path "$path" && helm_path=true
      is_ui_pack_path "$path" && ui_pack_path=true
      is_compose_scenes_path "$path" && compose_path=true
      is_web_path "$path" && web_path=true
      is_test_ops_path "$path" && test_ops_path=true
      is_k8s_levels_path "$path" && levels_path=true
      if is_k8s_path "$path" || { [ "$event" = push ] && is_publish_path "$path"; }; then
        k8s_path=true
      fi
    done <"$paths"
    # A main push runs every domain, which holds the page tests; only a pull
    # request's narrowed plan can leave them out.
    if [ "$event" = pull_request ] && [ "$docs_only" = false ] && [ "$docs_content" = true ]; then
      docs_pages=true
    fi
    if [ "$count" -eq 0 ]; then
      docs_only=false
      site=true
    elif [ "$docs_only" = true ]; then
      tests=false
      product=false
      ui_pack=false
      compose_scenes=false
      web_e2e=false
      test_ops=false
      otel=false
      quickstart=$guide
      helm=false
      k8s=false
      k8s_levels=false
      domains='[]'
    elif [ "$shared" = false ]; then
      # Only the web console (and prose) changed. The control-host image
      # bundles apps/web, so e2e and the product jobs stay on; what drops out
      # is the work no changed path can reach. The surface domain owns apps/web.
      site=true
      helm=false
      # A pull request builds the docs site, packs packages/ui and checks the
      # chart only for their own lists; apps/web is in none of them, but
      # apps/web/package.json is a core path of all three.
      if [ "$event" = pull_request ]; then
        site=$site_path
        ui_pack=$ui_pack_path
        helm=$helm_path
        compose_scenes=$compose_path
        web_e2e=$web_path
        test_ops=$test_ops_path
        otel=false
      fi
      # A main push lists the web package.json among what the images build from.
      if [ "$event" != push ] || [ "$k8s_path" = false ]; then k8s=false; fi
      k8s_levels=false
      quickstart=$guide
      domains='["surface"]'
    else
      site=true
      quickstart=true
      # The kind jobs run only for what the kind install builds, deploys or
      # runs. Over 2026-10-20..11-11 no app regression failed k8s-smoke alone
      # on a PR: quickstart, e2e, integration or check failed in the same run.
      # A commit a release needs runs them whatever it touches (below).
      [ "$k8s_path" = true ] || k8s=false
      k8s_levels=$levels_path
      # A pull request runs the docs site, the chart checks and the packed UI
      # library only when a path it builds from changed. A main push keeps them
      # all; ci-reuse.sh takes each from the PR run of the same tree where that
      # run passed it.
      if [ "$event" = pull_request ]; then
        site=$site_path
        helm=$helm_path
        ui_pack=$ui_pack_path
        compose_scenes=$compose_path
        web_e2e=$web_path
        test_ops=$test_ops_path
        otel=false
      fi
      # A pull request runs the integration domains that hold a test file its
      # changed paths reach (select-observe.ts select), none when no domain
      # does, and e2e and the guides only where a path can change what they
      # run; CI files, dependencies and anything unsorted run everything.
      # Should that selection fail, the declared rules choose instead, as they
      # did before it (integration-jobs.ts select). ci.yml alone sets
      # PLAN_DOMAINS: images.yml plans without bun and reads neither.
      # A main push keeps every domain, and only names the ones a pull request
      # with this diff would run (`selected`): ci-reuse.sh holds the PR run's
      # recorded domains to that.
      if [ "${PLAN_DOMAINS:-}" = true ]; then
        scripts=$(dirname "${BASH_SOURCE[0]}")
        if ! selection=$(bun "$scripts/select-observe.ts" select "$code_paths"); then
          echo "::warning::select-observe.ts select failed; the declared rules choose the integration domains (integration-jobs.ts select)"
          # A push whose selection fails names none and keeps reuse as it was.
          if ! selection=$(bun "$scripts/integration-jobs.ts" select "$code_paths"); then
            [ "$event" = push ] || exit 1
            selection=
          fi
        fi
        if [ "$event" = pull_request ]; then
          domains=$(sed -n 's/^domains=//p' <<<"$selection")
          files=$(sed -n 's/^files=//p' <<<"$selection")
          product=$(sed -n 's/^product=//p' <<<"$selection")
          case "$product" in
            true) ;;
            false) quickstart=$guide ;;
            *) echo "::error::the domain selection gave no product value" >&2; exit 1 ;;
          esac
          observe_paths="${RUNNER_TEMP}/ci-observe-paths"
          : >"$observe_paths"
          ci_changed=false
          while IFS= read -r -d '' path; do
            if [[ "$path" == .github/* ]] || is_ci_core_path "$path"; then
              ci_changed=true
            else
              printf '%s\0' "$path" >>"$observe_paths"
            fi
          done <"$code_paths"
          if [ "$ci_changed" = true ]; then
            if [ ! -s "$observe_paths" ]; then
              observed='[]'
            elif observation=$(bun "$scripts/select-observe.ts" select "$observe_paths" 2>/dev/null); then
              observed=$(sed -n 's/^domains=//p' <<<"$observation")
            fi
            [ -n "$observed" ] || observed=unknown
            if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
              printf '%s\n' \
                '### Integration domains' \
                '' \
                'This pull request changes CI files or root configuration, so it runs every domain.' \
                '' \
                '| | Domains |' \
                '|---|---|' \
                "| Planned | \`$domains\` |" \
                "| Without the CI and root files (select-observe.ts select) | \`$observed\` |" >>"$GITHUB_STEP_SUMMARY" || true
            fi
          fi
        else
          selected=$(sed -n 's/^domains=//p' <<<"$selection")
          # No domain to narrow to: reuse judges every domain.
          [ "$selected" != '[]' ] || selected=
        fi
      fi
    fi
  else
    echo "Event base differs from the checkout parent; keeping full validation"
  fi
fi

# ci.yml's main group drops a waiting push run for a newer push. The jobs a
# main push plans by path (the chart checks, the packed UI library, the
# SDK compatibility probe) then never saw what the dropped commits changed, so
# ci.yml's push (PLAN_DROPPED=true) also plans them for those changes, by the
# lists a pull request uses plus the publish paths, from the newest earlier
# commit whose push run passed: a cancelled, failed or unfinished run, or none
# (a commit another push carried), proves nothing. A dropped commit's own PR
# run may have left out integration domains, e2e and the guides by its paths
# (select-observe.ts select), so a dropped change outside the prose list
# plans every suite as well.
# `dropped` names that commit, or is `unknown` when it cannot be read within
# PLAN_DROPPED_SECONDS (the plan job has three minutes), and then every one of
# those jobs and suites is planned. Main is squash-merged: one parent.
dropped=
dropped_from() {
  local sha=$1 run n deadline=$((SECONDS + ${PLAN_DROPPED_SECONDS:-60}))
  # gh within what is left of the budget. GNU timeout bounds a stalled call on
  # the runners, with a KILL 2 s after a TERM it ignores; where it is missing
  # (macOS) only the next call is refused.
  budget_gh() {
    local left=$((deadline - SECONDS))
    [ "$left" -gt 0 ] || return 1
    if command -v timeout >/dev/null; then
      timeout -k 2 "$left" gh "$@"
    else
      gh "$@"
    fi
  }
  for ((n = 0; n < 30; n++)); do
    run=$(budget_gh api "repos/${GH_REPO:?}/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=1" \
      --jq '.workflow_runs[0] | "\(.status) \(.conclusion)"') || return 1
    if [ "$run" = "completed success" ]; then
      echo "$sha"
      return 0
    fi
    sha=$(budget_gh api "repos/${GH_REPO}/commits/${sha}" --jq '.parents[0].sha') || return 1
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 1
  done
  return 1
}
if [ "$event" = push ] && [ "${PLAN_DROPPED:-}" = true ] && [ -n "$diff_base" ]; then
  dropped_paths="${RUNNER_TEMP:?}/ci-dropped-paths"
  if ! from=$(dropped_from "$diff_base"); then
    dropped=unknown
  elif [ "$from" != "$diff_base" ]; then
    if fetch_commit "$from" &&
      git diff --name-only --no-renames -z "$from" "$diff_base" >"$dropped_paths"; then
      dropped=$from
    else
      dropped=unknown
    fi
  fi
  dropped_code=false
  if [ "$dropped" = unknown ]; then
    echo "::warning::cannot read which earlier main commits lack a passed push run; planning every job a main push plans by path"
    helm=true
    ui_pack=true
    dropped_code=true
  elif [ -n "$dropped" ]; then
    echo "No push run passed after ${dropped}; planning the jobs a main push plans by path for the changes since"
    while IFS= read -r -d '' path; do
      if is_helm_path "$path"; then helm=true; fi
      if is_ui_pack_path "$path"; then ui_pack=true; fi
      is_doc_path "$path" || dropped_code=true
    done <"$dropped_paths"
  fi
  if [ "$dropped_code" = true ]; then
    echo "A dropped change is not prose; planning every suite"
    selected=
    docs_only=false
    tests=true
    product=true
    quickstart=true
    domains=$all_domains
  fi
fi

# A main push runs k8s-smoke on every commit, whatever its paths, and the other
# heavy jobs on one a release needs, which holds its commit to the pass of all
# (daily-suites.yml runs them on main's head once a day). images.yml reads only
# k8s, to plan the chart publish, so that one stays by path there.
if [ "$event" = push ]; then
  k8s_levels=false
  compose_scenes=false
  web_e2e=false
  test_ops=false
  otel=false
  if release_pending; then
    echo "A release needs this commit; running every heavy job"
    k8s=true
    k8s_levels=true
    compose_scenes=true
    web_e2e=true
    test_ops=true
    otel=true
  fi
  [ "${PLAN_DROPPED:-}" != true ] || k8s=true
fi

# Site builds and deploys belong to pages.yml on release tags; CI verifies the site on PRs and by hand.
if [ "$event" = push ]; then
  site=false
fi

printf '%s\n' \
  "tests=$tests" \
  "product=$product" \
  "ui_pack=$ui_pack" \
  "compose_scenes=$compose_scenes" \
  "web_e2e=$web_e2e" \
  "test_ops=$test_ops" \
  "otel=$otel" \
  "site=$site" \
  "quickstart=$quickstart" \
  "docs_only=$docs_only" \
  "docs_pages=$docs_pages" \
  "helm=$helm" \
  "k8s=$k8s" \
  "k8s_levels=$k8s_levels" \
  "domains=$domains" \
  "base=$diff_base" \
  "dropped=$dropped" \
  "selected=$selected" \
  "observed=$observed" \
  "planned_as=$event" >>"${GITHUB_OUTPUT:?}"
[ -z "$files" ] || echo "files=$files" >>"$GITHUB_OUTPUT"
echo "CI plan: planned_as=$event files=$count docs_only=$docs_only docs_pages=$docs_pages tests=$tests product=$product ui_pack=$ui_pack compose_scenes=$compose_scenes web_e2e=$web_e2e test_ops=$test_ops otel=$otel site=$site quickstart=$quickstart helm=$helm k8s=$k8s k8s_levels=$k8s_levels domains=$domains selected=${selected:--} observed=${observed:--}"
