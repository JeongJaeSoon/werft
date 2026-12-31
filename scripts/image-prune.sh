#!/bin/sh
# What a published image does not ship: test sources, test helpers, testkit,
# the demo-account tools, and what its own app never runs (unused, below).
#
#   image-prune.sh --list   <root> <app>   print every such path under <root>
#   image-prune.sh --delete <root> <app>   remove them, then the workspace links
#                                          in node_modules that pointed at them
#
# The app Dockerfiles run --delete on a copy of the source tree (the `pruned`
# stage); the `local` target of apps/control-host/Dockerfile copies back only
# testkit and the demo tools it needs. images.yml's smoke runs --list inside
# the built image and fails on any output. Only <root>/apps and <root>/packages
# are searched for them: a dependency's own tests are not ours to remove. Out
# of node_modules in every image go what makes fake secrets for tests and what
# the PDF reader draws pages with.
set -eu

usage="usage: image-prune.sh --list|--delete <root> <app>"
mode="${1:?$usage}"
root="${2:?$usage}"
app="${3:?$usage}"
cd "$root"

matches() {
  # The egress proxy's /app is its own src/ alone, with neither directory.
  dirs=""
  for dir in apps packages; do [ -d "$dir" ] && dirs="$dirs $dir"; done
  [ -n "$dirs" ] || return 0
  # shellcheck disable=SC2086 # two fixed names
  find $dirs \
    -name node_modules -prune -o \
    \( -type d \( \
         -path packages/testkit -o \
         -path apps/web/src/demo -o \
         -path '*/src/testing' -o \
         -name test-support -o \
         -path '*/__fixtures__' -o \
         -path '*/__snapshots__' -o \
         -path packages/adapters/runtimes/registry/variants \
       \) -print -prune \) -o \
    \( -type f \( \
         -name '*.test.ts' -o -name '*.test.tsx' -o \
         -name '*.fixture.ts' -o \
         -path '*/src/testing.ts' -o \
         -path apps/control-host/src/api/route-error-coverage.ts -o \
         -path apps/control-host/src/cli/demo-accounts.ts -o \
         -path apps/control-host/src/cli/demo-data.ts \
       \) -print \)
}

# The secret filter's maker of fakes, wherever the package is installed.
fakes() {
  [ -d node_modules ] || return 0
  find node_modules -type f -path '*/@94soon/secret-filter/dist/fake.*'
}

# Of the PDF reader, what its text is not read with; and the canvas it draws
# pages on.
undrawn() {
  if [ -d node_modules/pdfjs-dist ]; then
    find node_modules/pdfjs-dist \
      -type d -name cmaps -prune -o \
      -type f ! -path '*/pdfjs-dist/package.json' \
      ! -path '*/pdfjs-dist/LICENSE' \
      ! -path '*/legacy/build/pdf.mjs' \
      ! -path '*/legacy/build/pdf.worker.mjs' -print
  fi
  if [ -d node_modules/@napi-rs ]; then
    find node_modules/@napi-rs -mindepth 1 -maxdepth 1 -name 'canvas*'
  fi
}

# The other apps' source, and packages the install brings that nothing loads:
# the tests' database and type declarations, which
# scripts/third-party-notices.ts names too. The control host serves
# apps/web/dist and answers from apps/docs/content.
unused() {
  case "$app" in
    control-host)
      find apps -mindepth 1 -maxdepth 1 ! -name control-host ! -name web ! -name docs
      find apps/web -mindepth 1 -maxdepth 1 ! -name dist
      find apps/docs -mindepth 1 -maxdepth 1 ! -name content
      find node_modules -mindepth 1 -maxdepth 2 \
        \( -path node_modules/@electric-sql/pglite -o -path node_modules/@types \
        -o -path node_modules/bun-types \) -prune -print
      ;;
    worker) find apps -mindepth 1 -maxdepth 1 ! -name worker ;;
  esac
}

# A workspace link whose target is gone (packages/testkit) after the delete.
dangling() {
  [ -d node_modules ] || return 0
  find node_modules -maxdepth 2 -xtype l
}

case "$mode" in
  --list)
    unused
    matches
    fakes
    undrawn
    dangling
    ;;
  --delete)
    unused | while IFS= read -r path; do rm -rf -- "$path"; done
    matches | while IFS= read -r path; do rm -rf -- "$path"; done
    fakes | while IFS= read -r path; do rm -f -- "$path"; done
    undrawn | while IFS= read -r path; do rm -rf -- "$path"; done
    dangling | while IFS= read -r link; do rm -f -- "$link"; done
    ;;
  *)
    echo "$usage" >&2
    exit 2
    ;;
esac
