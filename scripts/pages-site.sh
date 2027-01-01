#!/usr/bin/env bash
# Assembles the Pages site: the docs build at the root and the Scalar API
# reference below /api/.
#
#   pages-site.sh <docs-out> <site dir>
#
# Shared by ci.yml (a pull request proves the layout) and pages.yml (the site
# it deploys), so the two cannot drift apart. Both run it after the install
# that writes docs/openapi.json.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <docs-out> <site dir>" >&2
  exit 2
fi
docs="$1"
site="$2"

if [ ! -d "$docs" ]; then
  echo "::error::$docs is not a directory" >&2
  exit 1
fi
if [ -e "$site" ]; then
  echo "::error::$site exists; the site is assembled into a fresh directory" >&2
  exit 1
fi

mkdir -p "$site"
cp -R "$docs"/. "$site"/
# Next writes each page's index.txt a second time under this name (~68 MB in
# all), and its client never asks for it.
find "$site" -name '__next._full.txt' -delete

# The docs build owns the root; a docs page at /api would be silently merged
# with or replaced by the reference below.
if [ -e "$site/api" ]; then
  echo "::error::apps/docs produced api, which the Pages site reserves" >&2
  exit 1
fi

mkdir -p "$site/api"
cp docs/api/index.html docs/api/scalar.js "$site/api/"
# The install writes the spec, indented to be read; the published one need not
# be. -e fails on a file with nothing in it, which jq alone lets through.
jq -ce 'select(.paths != {} and .paths != null)' docs/openapi.json > "$site/api/openapi.json" || {
  echo "::error::docs/openapi.json is missing or has no API; run bun install first" >&2
  exit 1
}
ls "$site" "$site/api"
