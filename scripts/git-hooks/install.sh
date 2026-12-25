#!/bin/sh
# Turns on the git hooks in this directory. package.json runs it after every
# `bun install`, also where there is nothing to turn on: an image build, CI, an
# unpacked archive. It never fails the install and never replaces hooks that
# are already set up.
#
# core.hooksPath never points into the checkout: git would then run any hook a
# branch brings along, such as post-checkout, as soon as the branch is checked
# out. It points at a directory in the git directory instead, which holds only
# pre-commit and pre-push. Those two run the file of the same name in the
# worktree that commits or pushes, and nothing on a branch without it.

[ -z "${CI:-}" ] || exit 0
# An archive unpacked inside another repository is not a checkout of this one.
top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
[ "$top" = "$(pwd -P)" ] || exit 0

keep() {
  echo "git hooks not turned on: $1. To use this repository's hooks instead, remove that and run 'bun install' again." >&2
  exit 0
}
fail() {
  echo "git hooks not turned on: could not write to the git directory" >&2
  exit 0
}

if current=$(git config core.hooksPath); then
  # Ours: the relative path of an earlier version, or a clone that has moved.
  case "$current" in
    scripts/git-hooks | */werft-git-hooks) ;;
    *) keep "core.hooksPath is already '$current'" ;;
  esac
else
  for hook in "$(git rev-parse --git-path hooks)"/*; do
    case "$hook" in *.sample) continue ;; esac
    [ ! -x "$hook" ] || keep "$hook is already there"
  done
fi

# Absolute, because the worktrees share the setting.
hooks=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)/werft-git-hooks
mkdir -p "$hooks" || fail
for name in pre-commit pre-push; do
  # Moved into place whole: another worktree may be running the hook.
  cat >"$hooks/$name.$$" <<EOF || fail
#!/bin/sh
hook=scripts/git-hooks/$name
[ ! -x "\$hook" ] || exec "\$hook" "\$@"
EOF
  chmod +x "$hooks/$name.$$" && mv "$hooks/$name.$$" "$hooks/$name" || fail
done
[ "${current:-}" = "$hooks" ] || git config core.hooksPath "$hooks" || fail
