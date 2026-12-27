#!/usr/bin/env bash
# Merges a pull request that adds a migration into the main of this moment, for
# the `migration-order` job to test what merging it now would give.
#
# The checkout is the merge GitHub made when the run started, and a job run
# again gets that same merge, so main is fetched here every time. The pull
# request's side is that merge's second parent, the head the run is for. The
# whole tree is merged and not only the migrations: two of them can agree in
# either order and still not build what the merged schema.ts declares.
#
# Writes to $GITHUB_OUTPUT `main`, the tree of main's migrations it took, which
# `check` compares with main's once more; nothing when the pull request adds
# no migration, and then the job has nothing to test. Names both sides for
# migration-order.integration.test.ts in $GITHUB_ENV.
set -euo pipefail

folder=packages/db/migrations

head=$(git rev-parse --verify --quiet 'HEAD^2^{commit}') || {
  echo "::error::the checkout is not a merge with both parents (fetch-depth: 2)"
  exit 1
}
added=$(git diff --name-only --no-renames --diff-filter=A 'HEAD^1' HEAD -- "$folder")
if [ -z "$added" ]; then
  echo "This pull request adds no migration."
  exit 0
fi
# A merge needs the history down to where the two sides parted, not its files.
git fetch --quiet --no-tags --unshallow --filter=blob:none origin main
main=$(git rev-parse FETCH_HEAD)
echo "Main is at $main. This pull request adds:"
echo "$added"
echo "main=$(git rev-parse "$main:$folder")" >>"$GITHUB_OUTPUT"
{
  echo "MIGRATION_ORDER_MAIN=$main"
  echo "MIGRATION_ORDER_BRANCH=$head"
} >>"$GITHUB_ENV"
git checkout --quiet --detach "$main"
git -c user.name=ci -c user.email=ci@example.invalid merge --quiet --no-edit "$head" || {
  echo "::error::this pull request conflicts with main; merge main into it"
  exit 1
}
