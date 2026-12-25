#!/usr/bin/env bash
# Puts the migrations main has at this moment beside the ones a pull request
# adds, for migration-order.integration.test.ts to run in either order.
#
# The checkout is the merge GitHub made when the run started, and a job run
# again gets that same merge, so main's side is fetched here every time. The
# pull request's side stays the merge's: its files come from the head the run
# is for.
#
# Writes to $GITHUB_OUTPUT `main`, the tree of main's migrations it took, which
# `check` compares with main's once more; nothing when the pull request adds
# no migration, and then the job has nothing to test. Names both sides for the
# test in $GITHUB_ENV.
set -euo pipefail

folder=packages/db/migrations

git rev-parse --verify --quiet 'HEAD^2^{commit}' >/dev/null || {
  echo "::error::the checkout is not a merge with both parents (fetch-depth: 2)"
  exit 1
}
added=$(git diff --name-only --no-renames --diff-filter=A 'HEAD^1' HEAD -- "$folder")
if [ -z "$added" ]; then
  echo "This pull request adds no migration."
  exit 0
fi
git fetch --quiet --no-tags --depth=1 origin main
main=$(git rev-parse FETCH_HEAD)
git checkout --quiet "$main" -- "$folder"
echo "Main is at $main. This pull request adds:"
echo "$added"
echo "main=$(git rev-parse "$main:$folder")" >>"$GITHUB_OUTPUT"
{
  echo "MIGRATION_ORDER_MAIN=$main"
  echo "MIGRATION_ORDER_BRANCH=$(git rev-parse 'HEAD^2')"
} >>"$GITHUB_ENV"
