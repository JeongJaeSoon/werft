#!/usr/bin/env bash
# This checkout as a single-server release: builds the three images, pushes
# them to a registry of its own for their digests, and writes the bundle a
# release publishes, naming them, and its .sha256 into <out dir>.
#
#   BUNDLE_REGISTRY=<container name> tests/test-ops-runtime/bundle.sh <tag> <out dir>
#
#   BUNDLE_REGISTRY  the registry's container; the caller stops it
#   CONTROL_HOST_TARGET
#                    the control host's build stage (release); `local` holds
#                    testkit's fakes too
#   REGISTRY_IMAGE, BUN_IMAGE, BUILDKIT_SYNTAX, APT_UPGRADE_KEY, IMAGE_CACHE_ARCH
#                    as deploy/kind/up.sh takes them
#
# Needs GNU tar, as .github/scripts/test-ops-bundle.sh does.
set -euo pipefail

cd "$(dirname "$0")/../.."
tag="$1"
out="$2"
REGISTRY_IMAGE="${REGISTRY_IMAGE:-registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373}"
work="$(mktemp -d)"
trap 'rm -rf "${work:?}"' EXIT

docker run -d --rm --name "$BUNDLE_REGISTRY" -p 127.0.0.1::5000 "$REGISTRY_IMAGE" >/dev/null
registry="$(docker port "$BUNDLE_REGISTRY" 5000/tcp | sed -n '1s/.*:/localhost:/p')"
# publish <app>: builds it and prints it by the digest the registry gave.
publish() {
  local ref="${registry}/werft-$1:scene" target=()
  [ "$1" != control-host ] || target=(--target "${CONTROL_HOST_TARGET:-release}")
  docker build -q -f "apps/$1/Dockerfile" -t "$ref" ${target[@]+"${target[@]}"} \
    ${BUN_IMAGE:+--build-arg "BUN_IMAGE=$BUN_IMAGE"} \
    ${BUILDKIT_SYNTAX:+--build-arg "BUILDKIT_SYNTAX=$BUILDKIT_SYNTAX"} \
    ${APT_UPGRADE_KEY:+--build-arg "APT_UPGRADE_KEY=$APT_UPGRADE_KEY"} \
    ${IMAGE_CACHE_ARCH:+--cache-from "type=gha,scope=images-$1-${IMAGE_CACHE_ARCH}"} . >/dev/null || return
  docker push -q "$ref" >/dev/null || return
  docker inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$ref" | grep -m 1 "^${registry}/"
}
apps=(control-host worker egress-proxy)
pids=()
for app in "${apps[@]}"; do
  publish "$app" >"$work/$app" &
  pids+=("$!")
done
for i in "${!apps[@]}"; do
  wait "${pids[$i]}" || { echo "the ${apps[$i]} image was not built" >&2; exit 1; }
done

jq -n --arg tag "$tag" --arg commit "$(git rev-parse HEAD)" --arg api "$(<"$work/control-host")" \
  --arg worker "$(<"$work/worker")" --arg proxy "$(<"$work/egress-proxy")" \
  'def image: split("@") | {image: .[0], digest: .[1]};
  {schema: 1, tag: $tag, commit: $commit, workerRuntime: {},
    images: {"control-host": ($api | image), worker: ($worker | image), "egress-proxy": ($proxy | image)}}' \
  >"$work/release-manifest.json"
.github/scripts/test-ops-bundle.sh "$tag" "$work/release-manifest.json" "$out"
