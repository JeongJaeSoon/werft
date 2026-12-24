#!/bin/sh
# Turns on the git hooks in this directory. package.json runs it after every
# `bun install`, also where there is nothing to turn on: an image build, CI, an
# unpacked archive. It never fails the install and never replaces hooks that
# are already set up.
#
# The path is relative, so each worktree runs the hooks of its own branch, and
# a branch without this directory runs none.
hooks=scripts/git-hooks

[ -z "${CI:-}" ] || exit 0
# An archive unpacked inside another repository is not a checkout of this one.
top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
[ "$top" = "$(pwd -P)" ] || exit 0

keep() {
  echo "git hooks not turned on: $1. To use this repository's hooks instead: git config core.hooksPath $hooks" >&2
  exit 0
}

if current=$(git config core.hooksPath); then
  [ "$current" = "$hooks" ] || keep "core.hooksPath is already '$current'"
  exit 0
fi
own=$(git rev-parse --git-path hooks)
for hook in "$own"/*; do
  case "$hook" in *.sample) continue ;; esac
  [ ! -x "$hook" ] || keep "$hook is already there"
done
git config core.hooksPath "$hooks" || keep "git could not save the setting"
