#!/usr/bin/env bash
# The conversation runtime of a single-server installation, on real
# containers: this checkout as a release bundle (bundle.sh), installed by its
# scripts/test-ops.sh with no option, then runtime.scene.ts over it (a mention
# answered, a runtime lost under one, the runtime turned off and on). Slack and
# the model are fakes on the installation's network. Everything is deleted at
# the end.
#
#   tests/test-ops-runtime/run.sh
#
#   SCENE_OUT        directory for the logs of the containers; kept
#   IMAGE_MIRROR     prefix the installation's third-party images are pulled
#                    from instead, by the same digest
#   and the images' own, as bundle.sh takes them
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
cd "$root"
project="e2e-test-ops-$(openssl rand -hex 4)"
# test-ops.sh wants its settings outside the checkout, spelled without links.
work="$(cd "$(mktemp -d)" && pwd -P)"
out="${SCENE_OUT:-$work/out}"
mkdir -p "$out"

export TEST_OPS_PROJECT="$project"
export TEST_OPS_ENV_FILE="$work/test-ops.env"
export TEST_OPS_STATE_DIR="$work/state"
export TEST_OPS_OBJECT_STORE=localstack
mkdir "$work/bin"
cp "$here/bin/docker" "$work/bin/"
overlay="$work/bin/overlay.yml"
cp "$here/slack-env.yml" "$overlay"
export PATH="$work/bin:$PATH"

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
    "$TEST_OPS_SCRIPT" reset --yes >"$out/reset.log" 2>&1 || { cat "$out/reset.log" >&2; status=1; }
  else
    docker compose --project-name "$project" down --volumes --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf "${work:?}/state" "$TEST_OPS_ENV_FILE" "$work/setup.json"
  [ "$status" = 0 ] || echo "test-ops-runtime: failed; container logs in $out" >&2
  exit "$status"
}
trap finish EXIT

echo "== the bundle of $(git rev-parse HEAD)"
# The fakes run testkit from the control host's image.
BUNDLE_REGISTRY="$project-registry" CONTROL_HOST_TARGET=local "$here/bundle.sh" v0.0.0-scene "$work/release"
(cd "$work/release" && sha256sum -c werft-test-ops-v0.0.0-scene.tar.gz.sha256)
tar -xzf "$work/release/werft-test-ops-v0.0.0-scene.tar.gz" -C "$work"
bundle="$work/werft-test-ops-v0.0.0-scene"
export TEST_OPS_SCRIPT="$bundle/scripts/test-ops.sh"
control_host="$(jq -r '.images["control-host"] | "\(.image)@\(.digest)"' "$bundle/release-manifest.json")"

if [ -n "${IMAGE_MIRROR:-}" ]; then
  # mirrored <service> <compose file>: the service's own digest, elsewhere.
  mirrored() {
    printf '  %s:\n    image: %s/%s@%s\n' "$1" "$IMAGE_MIRROR" "$1" \
      "$(sed -nE "s#^ *image: .*$1:[^@ ]+@##p" "$2")"
  }
  {
    mirrored postgres infra/compose.core.yml
    mirrored localstack infra/compose.localstack.yml
  } >>"$overlay"
fi

echo "== scripts/test-ops.sh deploy, with no option"
echo '{"version":1,"connections":{},"repositories":{}}' >"$work/settings.json"
chmod 644 "$work/settings.json"
read -r api_port postgres_port localstack_port < <(bun -e '
  const held = [0, 0, 0].map(() => Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }));
  console.log(held.map((one) => one.port).join(" "));
  for (const one of held) one.stop();')
"$TEST_OPS_SCRIPT" init-config --console-origin "http://127.0.0.1:${api_port}" --api-port "$api_port" \
  --postgres-port "$postgres_port" --localstack-port "$localstack_port" \
  --installation-id "$project" --settings-document "$work/settings.json"
# No xfs disk here: the LocalStack test mode, which measures workspaces.
{ grep -v '^EXECUTION_WORKSPACE_QUOTA=' "$TEST_OPS_ENV_FILE"; echo EXECUTION_WORKSPACE_QUOTA=off; } >"$work/env"
chmod 600 "$work/env"
mv "$work/env" "$TEST_OPS_ENV_FILE"
"$TEST_OPS_SCRIPT" manifest "$bundle/release-manifest.json" "$work/settings.json" >"$work/release.json"
"$TEST_OPS_SCRIPT" deploy "$work/release.json"

fake() {
  local name="$1"
  shift
  docker run -d --rm --name "$project-$name" --network "${project}_default" --network-alias "$name" "$@" >/dev/null
}
fake mock-slack -p 127.0.0.1::4020 -e MOCK_SLACK_PUBLIC_URL=http://mock-slack:4020 \
  "$control_host" bun run /app/packages/testkit/src/fakes/slack-oidc-main.ts
fake fake-messages "$control_host" bun run /app/packages/testkit/src/fakes/anthropic-main.ts

{ set +x; } 2>/dev/null
# shellcheck source=../../scripts/lib/setup-link-token.sh
. scripts/lib/setup-link-token.sh
"$TEST_OPS_SCRIPT" setup-link --email "$E2E_OWNER_EMAIL" --out "$work/setup.json"
E2E_SETUP_TOKEN="$(sed -n '/"accept_path"/s/.*#setup=\([^"]*\)".*/\1/p' "$work/setup.json")"
E2E_OWNER_SECRET="$(openssl rand -hex 32)"
export E2E_SETUP_TOKEN E2E_OWNER_SECRET
export E2E_API_URL="http://127.0.0.1:${api_port}"
export E2E_COMPOSE_PROJECT="$project"
E2E_SLACK_URL="$(docker port "$project-mock-slack" 4020/tcp | sed -n '1s|.*:|http://127.0.0.1:|p')"
export E2E_SLACK_URL

echo "== scenes"
bun test --timeout 420000 ./tests/test-ops-runtime/runtime.scene.ts
