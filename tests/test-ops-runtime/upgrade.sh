#!/usr/bin/env bash
# A single-server installation of a published release, with saved sessions and
# an output file, upgraded to this checkout's product and taken back, each by
# the steps of the docs' Compose upgrade page (upgrade-compose.mdx):
#
#   install   the release's published bundle
#   backup    from the release's checkout, as a bundle installation has to
#   upgrade   control host, then egress proxy, then worker, from the target's
#   rollback  backup --stop --before-rollback there, upgrade in the release's
#
# upgrade.scene.ts says between them what has to go on. Slack and the model
# are fakes on the installation's network. It pulls, builds and starts a whole
# installation, and deletes it at the end.
#
#   UPGRADE_FROM=vX.Y.Z tests/test-ops-runtime/upgrade.sh
#
#   UPGRADE_FROM     the published release to install
#   UPGRADE_TARGET   the checkout to upgrade to, installed (this one)
#   UPGRADE_MANIFEST the target's release-manifest.json, of images that are
#                    published, used instead of building them
#   RESTORABLE_RECORDS  without it: directory of the records worker-compat.yml
#                    left of the builds the target's worker resumes
#   SCENE_OUT        directory for the logs of the containers; kept
#   and the images' own, as bundle.sh takes them
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
cd "$root"
from="${UPGRADE_FROM:?UPGRADE_FROM is the release to install, vX.Y.Z}"
[ -n "${UPGRADE_MANIFEST:-}" ] || : "${RESTORABLE_RECORDS:?RESTORABLE_RECORDS holds the resume records of worker-compat.yml}"
target="$(cd "${UPGRADE_TARGET:-$root}" && pwd -P)"
repository="${GITHUB_REPOSITORY:-JeongJaeSoon/werft}"
project="e2e-upgrade-$(openssl rand -hex 4)"
# test-ops.sh wants its settings outside the checkout, spelled without links.
work="$(cd "$(mktemp -d)" && pwd -P)"
out="${SCENE_OUT:-$work/out}"
mkdir -p "$out" "$work/bin"

export TEST_OPS_PROJECT="$project"
export TEST_OPS_ENV_FILE="$work/test-ops.env"
export TEST_OPS_STATE_DIR="$work/state"
export TEST_OPS_OBJECT_STORE=localstack
cp "$here/bin/docker" "$work/bin/"
cp "$here/slack-env.yml" "$work/bin/overlay.yml"
export PATH="$work/bin:$PATH"
# The script that manages the installation at each point: reset takes the one
# of the release that is deployed.
current=""

step() {
  echo "== $1"
  echo "$1" >"$out/step"
}
finish() {
  local status=$? id service
  { set +x; } 2>/dev/null
  for id in $(docker ps -aq --filter "label=com.docker.compose.project=${project}"); do
    service="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$id")"
    docker logs --timestamps "$id" >"$out/${service}-${id}.log" 2>&1 || true
  done
  [ "$status" = 0 ] || echo "upgrade.sh stopped at: $(cat "$out/step" 2>/dev/null || echo "the start")" >&2
  docker stop "$project-mock-slack" "$project-fake-messages" "$project-registry" >/dev/null 2>&1 || true
  if [ -n "$current" ] && [ -e "$TEST_OPS_STATE_DIR/current.json" ]; then
    "$current" reset --yes >"$out/reset.log" 2>&1 || { tail -n 30 "$out/reset.log" >&2; status=1; }
  fi
  git worktree remove --force "$work/from" >/dev/null 2>&1 || true
  rm -rf "${work:?}/bin" "${work:?}/bundle" "${work:?}/from"
  exit "$status"
}
trap finish EXIT

step "the bundle of $from, its checkout, and the images of $(git -C "$target" rev-parse --short HEAD)"
mkdir "$work/bundle"
bundle="$work/bundle/werft-test-ops-$from"
fetch_release() {
  local base="https://github.com/${repository}/releases/download/${from}"
  cd "$work/bundle"
  curl -fsSLO "$base/werft-test-ops-$from.tar.gz"
  curl -fsSLO "$base/werft-test-ops-$from.tar.gz.sha256"
  sha256sum -c "werft-test-ops-$from.tar.gz.sha256"
  tar -xzf "werft-test-ops-$from.tar.gz"
  git -C "$root" worktree add --quiet --detach "$work/from" "$(jq -r .commit "$bundle/release-manifest.json")"
  cd "$work/from"
  scripts/bun-install.sh --frozen-lockfile
}
(fetch_release) >"$out/release.log" 2>&1 &
fetching=$!
manifest="$work/bin/release-manifest.json"
if [ -n "${UPGRADE_MANIFEST:-}" ]; then
  # As it is: what it lacks, a release of it would.
  cp "$UPGRADE_MANIFEST" "$manifest"
  [ "$(jq -r .commit "$manifest")" = "$(git -C "$target" rev-parse HEAD)" ] ||
    { echo "$UPGRADE_MANIFEST is of $(jq -r .commit "$manifest"), not of the target" >&2; exit 1; }
else
  BUNDLE_REGISTRY="$project-registry" "$target/tests/test-ops-runtime/bundle.sh" v0.0.0-rehearsal "$work/target" >"$out/build.log" 2>&1 ||
    { tail -n 50 "$out/build.log" >&2; exit 1; }
fi
wait "$fetching" || { tail -n 50 "$out/release.log" >&2; exit 1; }
if [ -z "${UPGRADE_MANIFEST:-}" ]; then
  tar -xzOf "$work/target/werft-test-ops-v0.0.0-rehearsal.tar.gz" \
    werft-test-ops-v0.0.0-rehearsal/release-manifest.json >"$work/built.json"
  # As a release's manifest says it: what the worker image prints, and the
  # builds its resume test named.
  mkdir "$work/staged"
  docker run --rm -i --network none --entrypoint bun "$(jq -r '.images.worker | "\(.image)@\(.digest)"' "$work/built.json")" \
    run apps/worker/src/image-runtime.ts <<<'{}' | jq '{runtime: del(.profiles)}' >"$work/staged/worker.json"
  .github/scripts/restorable-runtimes.sh merge "$RESTORABLE_RECORDS" "$work/staged"
  jq --slurpfile worker "$work/staged/worker.json" '.workerRuntime = $worker[0].runtime' "$work/built.json" >"$manifest"
fi
cp "$here/bin/bun" "$work/bin/"

step "install $from from its bundle"
current="$bundle/scripts/test-ops.sh"
echo '{"version":1,"connections":{},"repositories":{}}' >"$work/settings.json"
chmod 644 "$work/settings.json"
read -r api_port postgres_port localstack_port < <(bun -e '
  const held = [0, 0, 0].map(() => Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }));
  console.log(held.map((one) => one.port).join(" "));
  for (const one of held) one.stop();')
"$current" init-config --console-origin "http://127.0.0.1:${api_port}" --api-port "$api_port" \
  --postgres-port "$postgres_port" --localstack-port "$localstack_port" \
  --installation-id "$project" --settings-document "$work/settings.json"
# No xfs disk here: the LocalStack test mode, which measures workspaces.
{ grep -v '^EXECUTION_WORKSPACE_QUOTA=' "$TEST_OPS_ENV_FILE"; echo EXECUTION_WORKSPACE_QUOTA=off; } >"$work/env"
chmod 600 "$work/env"
mv "$work/env" "$TEST_OPS_ENV_FILE"
"$current" manifest "$bundle/release-manifest.json" "$work/settings.json" >"$work/release-old.json"
"$current" deploy "$work/release-old.json"

# The fakes run this checkout's code on the release's image, which has Bun.
control_host="$(jq -r .images.control_host "$work/release-old.json")"
fake() {
  local name="$1"
  shift
  docker run -d --rm --name "$project-$name" --network "${project}_default" --network-alias "$name" \
    -v "$root:/app:ro" --entrypoint bun "$@" >/dev/null
}
fake mock-slack -p 127.0.0.1::4020 -e MOCK_SLACK_PUBLIC_URL=http://mock-slack:4020 \
  "$control_host" run /app/packages/testkit/src/fakes/slack-oidc-main.ts
# 4011 is its control port, which says what the model was sent.
fake fake-messages -p 127.0.0.1::4011 "$control_host" run /app/packages/testkit/src/fakes/anthropic-main.ts
published() { docker port "$project-$1" "$2/tcp" | sed -n '1s|.*:|http://127.0.0.1:|p'; }

# shellcheck source=../../scripts/lib/setup-link-token.sh
. scripts/lib/setup-link-token.sh
export UPGRADE_SETUP_LINK="$work/setup.json"
"$current" setup-link --email "$E2E_OWNER_EMAIL" --out "$UPGRADE_SETUP_LINK" >/dev/null
E2E_OWNER_SECRET="$(openssl rand -hex 24)"
E2E_SLACK_URL="$(published mock-slack 4020)"
E2E_MESSAGES_URL="$(published fake-messages 4011)"
export E2E_OWNER_SECRET E2E_SLACK_URL E2E_MESSAGES_URL
export E2E_API_URL="http://127.0.0.1:${api_port}"
export UPGRADE_STATE="$work/scene.json"
scene() {
  step "scene: $1"
  UPGRADE_STAGE="$1" bun test --timeout 420000 ./tests/test-ops-runtime/upgrade.scene.ts
}
scene saved

step "backup, from the checkout of $from"
"$work/from/scripts/test-ops.sh" backup

# asked: how many sessions the gate that just refused wants approved, and why;
# sets $affected to their list.
asked() {
  local lists=("$TEST_OPS_STATE_DIR"/upgrade-*.sessions)
  affected="${lists[${#lists[@]} - 1]}"
  echo "the gate asks to approve $(grep -c . "$affected") session(s): $(grep -E 'have checkpoints it cannot restore|upgrade impact:|could not classify' "$out/gate.log" | tail -n 1)"
  jq -r --rawfile ids "$affected" '.sessions | {"report, GitHub on": .report.id, "resting, GitHub off": .resting.id,
      "untouched, GitHub on": .untouched[0].id, "untouched, GitHub off": .untouched[1].id}
    | to_entries[] | select(.value as $id | $ids | contains($id)) | "  \(.key): \(.value)"' "$UPGRADE_STATE"
}
# gated <command...>: runs it, and keeps what it said for asked.
gated() {
  "$@" 2>&1 | tee "$out/gate.log"
}

# 94S-4459: the gate leaves GitHub out of the settings it works a session's
# profile out from, so it lists every session with GitHub on, though those go
# on. Until that is fixed a list of nothing else is approved, and the scenes see
# each of them go on with its file. Take this and its calls out with the fix.
#
# github_only <checkout> <worker image> <ids file> [verify-restore option...]:
# whether all it says against each of the sessions is its profile, and each has
# GitHub on. Its words are printed.
github_only() {
  local checkout="$1" image="$2" ids="$3" id said only='^[^:]* plan: incompatible with the target image \(checkpoint → image\): profileSha256 [0-9a-f]+ → [0-9a-f]+$'
  shift 3
  # It exits 5 when it has something against a session.
  "$checkout/scripts/verify-restore.sh" --project "$project" --image "$image" "$@" >"$out/reasons.log" 2>&1 || true
  while read -r id; do
    said="$(sed -n "s/^FAIL \(${id}@.*\)/\1/p" "$out/reasons.log")"
    echo "  ${said:-${id}: verify-restore has nothing against it}"
    if [[ "$said" == *$'\n'* ]] || ! grep -Eq "$only" <<<"$said" ||
      ! jq -e --arg id "$id" '.sessions | [.report.id, .untouched[0].id] | index($id)' "$UPGRADE_STATE" >/dev/null; then
      echo "that is more than 94S-4459 explains" >&2
      return 1
    fi
  done <"$ids"
}

# A plain upgrade asks for no other approval: every saved session is one the
# target resumes.
"$target/scripts/test-ops.sh" manifest "$manifest" "$work/settings.json" >"$work/release-new.json"
phase() {
  local images="$1"
  jq --slurpfile old "$work/release-old.json" --arg images "$images" \
    '.images = $old[0].images + (.images | with_entries(select(.key | IN($images | split(" ")[]))))' \
    "$work/release-new.json" >"$work/release-phase.json"
  step "upgrade: $images"
  local status=0
  gated "$target/scripts/test-ops.sh" upgrade "$work/release-phase.json" || status=$?
  if [ "$status" = 3 ]; then
    asked
    jq -c '.workerRuntime.restorableRuntimes // []' "$manifest" >"$work/restorable.json"
    github_only "$target" "$(jq -r .images.worker "$work/release-phase.json")" "$affected" \
      --restorable-runtimes "$work/restorable.json" || exit 3
    cp "$affected" "$work/approved.txt"
    status=0
    gated "$target/scripts/test-ops.sh" upgrade "$work/release-phase.json" --approve-sessions "$work/approved.txt" || status=$?
  else
    echo "the gate asked for no approval"
  fi
  [ "$status" = 0 ] || exit "$status"
  current="$target/scripts/test-ops.sh"
}
container() { docker ps -q --filter "label=com.docker.compose.project=${project}" --filter "label=com.docker.compose.service=$1"; }
# named <control host's version> <egress proxy's>: what the two say they are.
named() {
  local service want="$1" says
  for service in api egress-proxy; do
    says="$(docker exec "$(container "$service")" printenv WERFT_VERSION || true)"
    echo "the ${service} says it is ${says:-nothing}"
    [ "$says" = "$want" ] || { echo "not ${want}" >&2; exit 1; }
    want="$2"
  done
}
tag="$(jq -r .tag "$manifest")"
named "$from" "$from"
phase "control_host"
named "$tag" "$from"
scene first
phase "control_host egress_proxy"
phase "control_host egress_proxy worker"
named "$tag" "$tag"
docker exec "$(container api)" bun run apps/control-host/src/cli/cut-turn-retry-since.ts
scene upgraded

step "backup --stop --before-rollback, from the target's checkout"
"$current" backup --stop --before-rollback
step "upgrade back to $from, from its checkout"
back() { gated "$work/from/scripts/test-ops.sh" upgrade "$work/release-old.json" "$@"; }
status=0
back || status=$?
if [ "$status" = 3 ]; then
  # Sessions the target saved may be more than the release can read, which an
  # operator approves (upgrade-compose.mdx). One it never ran may not.
  asked
  grep -Ff <(jq -r '.sessions.untouched[].id' "$UPGRADE_STATE") "$affected" >"$work/untouched.txt" || true
  github_only "$work/from" "$(jq -r .images.worker "$work/release-old.json")" "$work/untouched.txt" ||
    { echo "the rollback refuses a session that only $from ever ran" >&2; exit 1; }
  cp "$affected" "$work/approved.txt"
  back --approve-sessions "$work/approved.txt"
elif [ "$status" != 0 ]; then
  exit "$status"
fi
current="$work/from/scripts/test-ops.sh"
named "$from" "$from"
scene back
step "done"
