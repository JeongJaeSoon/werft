#!/usr/bin/env bash
# The conversation runtime of a single-server installation, on real
# containers: this checkout's images, installed by scripts/test-ops.sh with no
# option, then runtime.scene.ts over it (a mention answered, a runtime lost
# under one, the runtime turned off and on). Slack and the model are fakes on
# the installation's network. Everything is deleted at the end.
#
#   tests/test-ops-runtime/run.sh
#
#   SCENE_OUT        directory for the logs of the containers; kept
#   REGISTRY_IMAGE   registry the images are pushed to for their digests
#   BUN_IMAGE, BUILDKIT_SYNTAX, APT_UPGRADE_KEY, IMAGE_CACHE_ARCH
#                    as deploy/kind/up.sh takes them
#   IMAGE_MIRROR     prefix the installation's third-party images are pulled
#                    from instead, by the same digest
#
# The checkout must have no local change: test-ops.sh deploys a commit.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
cd "$root"
REGISTRY_IMAGE="${REGISTRY_IMAGE:-registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373}"
project="e2e-test-ops-$(openssl rand -hex 4)"
# test-ops.sh wants its settings outside the checkout, spelled without links.
work="$(cd "$(mktemp -d)" && pwd -P)"
out="${SCENE_OUT:-$work/out}"
mkdir -p "$out"

export TEST_OPS_PROJECT="$project"
export TEST_OPS_ENV_FILE="$work/test-ops.env"
export TEST_OPS_STATE_DIR="$work/state"
export TEST_OPS_OBJECT_STORE=localstack
export PATH="$here/bin:$PATH"

finish() {
  local status=$? id
  { set +x; } 2>/dev/null
  # Whatever is left stopped is listed too: a killed runtime stays for its log.
  for id in $(docker ps -aq --filter "label=com.docker.compose.project=${project}"); do
    docker logs --timestamps "$id" >"$out/$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$id")-${id}.log" 2>&1 || true
  done
  docker stop "$project-mock-slack" "$project-fake-messages" "$project-registry" >/dev/null 2>&1 || true
  # A deploy that failed records no release for reset to delete.
  if [ -e "$TEST_OPS_STATE_DIR/current.json" ]; then
    scripts/test-ops.sh reset --yes >"$out/reset.log" 2>&1 || { cat "$out/reset.log" >&2; status=1; }
  else
    docker compose --project-name "$project" down --volumes --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf "${work:?}/state" "$TEST_OPS_ENV_FILE" "$work/setup.json"
  [ "$status" = 0 ] || echo "test-ops-runtime: failed; container logs in $out" >&2
  exit "$status"
}
trap finish EXIT

echo "== images of $(git rev-parse HEAD)"
docker run -d --rm --name "$project-registry" -p 127.0.0.1::5000 "$REGISTRY_IMAGE" >/dev/null
registry="$(docker port "$project-registry" 5000/tcp | sed -n '1s/.*:/localhost:/p')"
# publish <app>: builds it and prints it by the digest the registry gave.
publish() {
  local ref="${registry}/werft-$1:scene" target=()
  # The fakes run testkit from the control host's image.
  [ "$1" != control-host ] || target=(--target local)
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
  publish "$app" >"$work/image-$app" &
  pids+=("$!")
done
for i in "${!apps[@]}"; do
  wait "${pids[$i]}" || { echo "the ${apps[$i]} image was not built" >&2; exit 1; }
done

# bin/docker lays this over the installation: the mock Slack's addresses.
export SCENE_OVERLAY="$here/slack-env.yml"
if [ -n "${IMAGE_MIRROR:-}" ]; then
  SCENE_OVERLAY="$work/overlay.yml"
  cp "$here/slack-env.yml" "$SCENE_OVERLAY"
  # mirrored <service> <compose file>: the service's own digest, elsewhere.
  mirrored() {
    printf '  %s:\n    image: %s/%s@%s\n' "$1" "$IMAGE_MIRROR" "$1" \
      "$(sed -nE "s#^ *image: .*$1:[^@ ]+@##p" "$2")"
  }
  {
    mirrored postgres infra/compose.core.yml
    mirrored localstack infra/compose.localstack.yml
  } >>"$SCENE_OVERLAY"
fi

echo "== scripts/test-ops.sh deploy, with no option"
cp tests/fixtures/settings/fake-model.json "$work/settings.json"
chmod 644 "$work/settings.json"
read -r api_port postgres_port localstack_port < <(bun -e '
  const held = [0, 0, 0].map(() => Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }));
  console.log(held.map((one) => one.port).join(" "));
  for (const one of held) one.stop();')
scripts/test-ops.sh init-config --console-origin "http://127.0.0.1:${api_port}" --api-port "$api_port" \
  --postgres-port "$postgres_port" --localstack-port "$localstack_port" \
  --installation-id "$project" --settings-document "$work/settings.json"
# No xfs disk here: the LocalStack test mode, which measures workspaces.
{ grep -v '^EXECUTION_WORKSPACE_QUOTA=' "$TEST_OPS_ENV_FILE"; echo EXECUTION_WORKSPACE_QUOTA=off; } >"$work/env"
chmod 600 "$work/env"
mv "$work/env" "$TEST_OPS_ENV_FILE"
jq -n --arg commit "$(git rev-parse HEAD)" --arg api "$(<"$work/image-control-host")" \
  --arg worker "$(<"$work/image-worker")" --arg proxy "$(<"$work/image-egress-proxy")" \
  --arg settings "$(bun run scripts/lib/test-ops.ts settings-digest "$work/settings.json")" \
  '{source_commit: $commit, images: {control_host: $api, worker: $worker, egress_proxy: $proxy}, settings_digest: $settings}' \
  >"$work/release.json"
scripts/test-ops.sh deploy "$work/release.json"

fake() {
  local name="$1"
  shift
  docker run -d --rm --name "$project-$name" --network "${project}_default" --network-alias "$name" "$@" >/dev/null
}
fake mock-slack -p 127.0.0.1::4020 -e MOCK_SLACK_PUBLIC_URL=http://mock-slack:4020 \
  "$(<"$work/image-control-host")" bun run /app/packages/testkit/src/fakes/slack-oidc-main.ts
fake fake-messages "$(<"$work/image-control-host")" bun run /app/packages/testkit/src/fakes/anthropic-main.ts

{ set +x; } 2>/dev/null
# shellcheck source=../../scripts/lib/setup-link-token.sh
. scripts/lib/setup-link-token.sh
scripts/test-ops.sh setup-link --email "$E2E_OWNER_EMAIL" --out "$work/setup.json"
E2E_SETUP_TOKEN="$(sed -n '/"accept_path"/s/.*#setup=\([^"]*\)".*/\1/p' "$work/setup.json")"
E2E_OWNER_SECRET="$(openssl rand -hex 32)"
export E2E_SETUP_TOKEN E2E_OWNER_SECRET
export E2E_API_URL="http://127.0.0.1:${api_port}"
export E2E_COMPOSE_PROJECT="$project"
E2E_SLACK_URL="$(docker port "$project-mock-slack" 4020/tcp | sed -n '1s|.*:|http://127.0.0.1:|p')"
export E2E_SLACK_URL

echo "== scenes"
bun test --timeout 420000 ./tests/test-ops-runtime/runtime.scene.ts
