#!/usr/bin/env bash
# The OCI labels of an app image that must not be the bun base image's own:
# `image-labels.sh <control-host|worker|egress-proxy> <image ref>`.
#
# `revision` is this run's commit (GITHUB_SHA), the one a release's manifest
# names as `commit`. images.yml sets the labels on its build steps; its build
# and publish jobs run this on what they built.
set -euo pipefail

app="$1"
image="$2"
sha="${GITHUB_SHA:?}"

labels="$(docker image inspect --format '{{json .Config.Labels}}' "$image")"
jq . <<<"$labels"

label() {
  jq -r --arg name "org.opencontainers.image.$1" '.[$name] // ""' <<<"$labels"
}

expect() {
  local got
  got="$(label "$1")"
  if [ "$got" != "$2" ]; then
    echo "::error::${image}: label org.opencontainers.image.$1 is '${got}', not '$2'"
    exit 1
  fi
}

expect revision "$sha"
expect source https://github.com/JeongJaeSoon/werft
expect url https://github.com/JeongJaeSoon/werft
expect title "werft-${app}"

created="$(label created)"
if ! [[ "$created" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; then
  echo "::error::${image}: label org.opencontainers.image.created is '${created}', not a UTC second"
  exit 1
fi
