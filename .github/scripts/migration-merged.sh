#!/usr/bin/env bash
# On a push to main, names what the `migration-order` job tests there: every
# commit since the last release that added a migration, each with the head its
# pull request had.
#
# All of them and not only the pushed commit: a push run waiting behind another
# is dropped when a newer push comes, so the pushed commit may be the first one
# tested, and a problem must stay red until somebody puts it right, for a
# release looks at its own commit's run alone.
#
# Writes to $GITHUB_ENV, for migration-order.integration.test.ts, the release
# (MIGRATION_ORDER_MAIN) and `<commit>:<head>` of each, oldest first
# (MIGRATION_ORDER_MERGED); nothing when no migration came in since. A commit
# whose pull request cannot be read fails: nobody can say what it was tested
# with.
#
# env: GH_REPO, GH_TOKEN
set -euo pipefail

# The names of what each commit added; no file is read.
git fetch --quiet --tags --unshallow --filter=blob:none origin main
release=$("$(dirname "$0")/../../scripts/lib/release-tags.sh" newest)
added=$(git log --first-parent --reverse --no-renames --diff-filter=A \
  --format=%H "$release..HEAD" -- ':(glob)packages/db/migrations/*.sql')
if [ -z "$added" ]; then
  echo "No migration came into main since $release."
  exit 0
fi

merged=
while read -r commit; do
  pull=$(gh api "repos/${GH_REPO:?}/commits/$commit/pulls" \
    --jq ".[] | select(.merge_commit_sha == \"$commit\" and .base.ref == \"main\") | \"\\(.number) \\(.head.sha)\"")
  if ! [[ "$pull" =~ ^([0-9]+)\ ([0-9a-f]{40})$ ]]; then
    echo "::error::no one pull request was merged as $commit"
    exit 1
  fi
  head=${BASH_REMATCH[2]}
  git fetch --quiet --no-tags --filter=blob:none origin "refs/pull/${BASH_REMATCH[1]}/head"
  git rev-parse --verify --quiet "$head^{commit}" >/dev/null || {
    echo "::error::the head of #${BASH_REMATCH[1]}, $head, cannot be read"
    exit 1
  }
  echo "$(git log -1 --format='%h %s' "$commit") from $head"
  merged="$merged${merged:+ }$commit:$head"
done <<<"$added"
{
  echo "MIGRATION_ORDER_MAIN=$(git rev-parse "$release^{commit}")"
  echo "MIGRATION_ORDER_MERGED=$merged"
} >>"$GITHUB_ENV"
