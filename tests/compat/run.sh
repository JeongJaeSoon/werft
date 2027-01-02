#!/usr/bin/env bash
# A new control-host against an old release's worker, the way an upgrade
# meets it:
#
#   1  the old release, from its own checkout and its own images
#   2  this checkout's migrate (the new schema) under the old control-host
#   3  this checkout's proxy, image and settings
#   4  this checkout's control-host in every role, the old worker image
#
# 3 and 4 run in the order CHANGELOG.md's newest release tells an operator
# (tests/compat/upgrade-order.ts), the proxy first where it tells none; each
# stage writes the part it brought up to $COMPAT_OUT/applied, and the run
# fails unless that is the told order.
#
# Where a migration the old release lacks says the servers stop first
# (upgrade-order.ts stops-first), 2 drives the old release before its api,
# slack and scheduler stop, migrates with them down, and no old server meets
# the new schema; 3 is then driven once the new api is up.
#
# and with COMPAT_RESUME=1, the scene a release's restorableRuntimes rests on:
#
#   5  a turn that thinks and runs a tool, checkpointed on the old worker
#   6  the new worker image for every launch, its runtime naming the old
#      image's build as one it resumes: that session resumes on it
#
# The new API grants no private upstream while a proxy that does not report
# its own addresses is still running: with the control-host first, stage 4's
# turns reach only what needs no such grant until stage 3.
#
# One compose project lives through all four, so the database, object
# store, installation id and secrets stay, except the catalog MCP's.
# tests/compat/upgrade.compat.ts drives one stage at a time; the pass is
# completed turns, not the absence of a 400.
#
#   COMPAT_ENGINE              claude_agent_sdk
#   COMPAT_OLD_DIR             the old release's checkout, installed
#   COMPAT_OLD_CONTROL_HOST    the old release's images, pulled
#   COMPAT_OLD_WORKER          (the engine's worker image)
#   COMPAT_OLD_EGRESS_PROXY
#   COMPAT_NEW_CONTROL_HOST    the control-host under test, pulled; empty
#                              builds it from this checkout
#   COMPAT_NEW_EGRESS_PROXY    the proxy under test, the same way
#   COMPAT_RESUME=1            stages 5 and 6
#   COMPAT_NEW_WORKER          their worker image under test, the same way
#   COMPAT_OUT                 logs and records (default: a fresh temp dir);
#                              `stage` names the stage last begun, and
#                              builds.json the two worker images' runtimes
#                              once stage 6 has read them
#   COMPAT_MIRROR=1            CI: each checkout's tests/e2e/compose.ci-mirror.yml
#                              over its own stack, so nothing comes from Docker Hub
#
# Stage 1 runs the old checkout's own tests/e2e/run.sh (E2E_UP_ONLY=1) with
# an overlay that swaps its builds for the release images and points the
# fake model, fake MCP and fake git at this checkout, whose driver scripts
# them. Everything the run started is removed on exit.
#
# A release that read keys from Secrets Manager gets the fake GitHub App's
# key handed into its secrets service after stage 1 comes up, and the keys
# of its connections and repositories are stored as the first owner before
# the migrate, after which such a release finds no owner and lets nobody
# write installation settings. The migrate retires its catalog MCP servers
# with their stored values, so none is stored for them.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
. scripts/lib/seed-credentials.sh

: "${COMPAT_ENGINE:?}" "${COMPAT_OLD_DIR:?}" "${COMPAT_OLD_CONTROL_HOST:?}"
: "${COMPAT_OLD_WORKER:?}" "${COMPAT_OLD_EGRESS_PROXY:?}"
new_control_host="${COMPAT_NEW_CONTROL_HOST:-}"
new_egress_proxy="${COMPAT_NEW_EGRESS_PROXY:-}"
new_worker="${COMPAT_NEW_WORKER:-}"
# The image every worker role and the scheduler's launches take: the old one
# until stage 6.
worker_image="$COMPAT_OLD_WORKER"
old="$(cd "$COMPAT_OLD_DIR" && pwd)"
out="${COMPAT_OUT:-$(mktemp -d "${TMPDIR:-/tmp}/compat.XXXXXX")}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"

case "$COMPAT_ENGINE" in
  claude_agent_sdk)
    engine_files=()
    model_overlay=infra/compose.fake-model.yml ;;
  *) echo "COMPAT_ENGINE is claude_agent_sdk" >&2; exit 2 ;;
esac
files=(-f infra/compose.yml -f tests/e2e/compose.yml
  ${engine_files[@]+"${engine_files[@]}"} -f "$model_overlay")
old_mirror=""
if [ "${COMPAT_MIRROR:-0}" = 1 ]; then
  old_mirror="$old/tests/e2e/compose.ci-mirror.yml"
  files+=(-f tests/e2e/compose.ci-mirror.yml)
fi
for file in "${files[@]}"; do
  [ "$file" = -f ] || [ -f "$old/$file" ] || {
    echo "compat: the old release has no ${file}; it predates this engine's conformance stack" >&2
    exit 2
  }
done

# The services of a checkout's stack that run each app image, read from its
# own compose files: a role the release has and this checkout lacks (or the
# reverse) is named only where it exists. Arguments after the checkout are more
# `-f` pairs, read on top of `files`.
config_json() {
  local dir="$1"
  shift
  (cd "$dir" && API_IMAGE=compat-control-host WORKER_IMAGE=compat-worker \
    EGRESS_PROXY_IMAGE=compat-egress-proxy \
    docker compose "${files[@]}" "$@" --profile apps config --format json)
}
roles() {
  config_json "$@" |
    jq -r '.services | to_entries[]
      | (.value.build.dockerfile // "") as $file
      | if .key == "fake-git" or (.key == "fake-mcp" and $file != "") then "fake-build \(.key)"
        elif .value.image == "compat-control-host" or ($file | endswith("apps/control-host/Dockerfile")) then "control-host \(.key)"
        elif .value.image == "compat-worker" or ($file | endswith("apps/worker/Dockerfile")) then "worker \(.key)"
        elif .value.image == "compat-egress-proxy" or ($file | endswith("apps/egress-proxy/Dockerfile")) then "egress-proxy \(.key)"
        elif ((.value.volumes // []) | any(.target == "/app")) then "fake \(.key)"
        else empty end'
}

# The object store as the API signs for it and workers reach it: a service
# of its own (scripts/d2-gate/chaos.ts, with no rule armed, passing every
# request on to localstack), as an operator's store beside the stack is.
# The stack's own localstack service is one whose addresses the scheduler
# reads and reports as the installation's (x-inspected-services). A release
# up to v0.6.14 gives the grant for a store at such an address no mark, and
# its proxy let it through by its credential list; a proxy without that list
# refuses it. So the local stack's localstack with the proxy upgraded first
# is not a supported order (the API goes first there, or both together), and
# stage 3 is not asked for it.
store=compat-s3:4566
# What the old proxy lets through while the old API has not judged the store
# yet; this checkout's API reads it only to keep the seeded rows as private.
export EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST="fake-git:3000,fake-messages:4010,fake-mcp:4020,${store}"

# An overlay naming `image` for every service of an app role, without its
# build; the fakes run from this checkout. A role given no image keeps the
# build of its own compose files. The API signs for `store`, which it adds.
overlay() {
  local dir="$1" control_host="$2" egress_proxy="$3" path="$4" own
  shift 4
  # A fake runs this checkout's code, so it starts the way this checkout's
  # files start it: a release names the paths its own testkit had.
  own="$(config_json "$root")"
  own_field() {
    jq -c --arg s "$1" --arg f "$2" '.services[$s][$f] // empty' <<<"$own"
  }
  {
    echo "services:"
    roles "$dir" "$@" | while read -r role service; do
      local image="" command dockerfile
      case "$role" in
        control-host) image="$control_host" ;;
        worker) image="$worker_image" ;;
        egress-proxy) image="$egress_proxy" ;;
      esac
      echo "  ${service}:"
      case "$role" in
        fake-build | fake)
          if [ "$role" = fake-build ]; then
            printf '    build:\n      context: %s\n' "$root"
            dockerfile="$(jq -r --arg s "$service" '.services[$s].build | "\(.dockerfile // "")\t\(.target // "")"' <<<"$own")"
            [ -z "${dockerfile%%$'\t'*}" ] || printf '      dockerfile: %s\n' "${dockerfile%%$'\t'*}"
            [ -z "${dockerfile#*$'\t'}" ] || printf '      target: %s\n' "${dockerfile#*$'\t'}"
          else
            printf '    volumes: !override\n      - %s:/app:ro\n' "$root"
          fi
          command="$(own_field "$service" command)"
          if [ -n "$command" ]; then
            printf '    command: !override %s\n' "$command"
          else
            printf '    command: !reset null\n'
          fi
          continue ;;
      esac
      if [ -n "$image" ]; then
        printf '    image: %s\n    build: !reset null\n' "$image"
      fi
      # The worker image is the current one, so every launch and every resume
      # runs it. A previous image would also need its runtime stamp
      # (WORKER_IMAGE_PREVIOUS_RUNTIME), which this stack does not set.
      if [ "$service" = scheduler ]; then
        printf '    environment:\n      WORKER_IMAGE: %s\n' "${worker_image:-$WORKER_IMAGE}"
      fi
      if [ "$service" = api ]; then
        printf '    environment:\n      AWS_ENDPOINT_URL: http://%s\n' "$store"
        printf '    depends_on:\n      compat-s3:\n        condition: service_healthy\n'
      fi
    done
    # The same in every overlay, so no stage recreates it. The old
    # control-host image has bun and is pulled before stage 1.
    printf '  compat-s3:\n    image: %s\n' "$COMPAT_OLD_CONTROL_HOST"
    printf '    entrypoint: ["bun", "run", "/app/scripts/d2-gate/chaos.ts"]\n'
    printf '    environment:\n      CHAOS_LOG_MAX: "1"\n'
    printf '    volumes:\n      - %s:/app:ro\n' "$root"
    printf '    healthcheck:\n      test: ["CMD", "bun", "-e", "await fetch(%s)"]\n' \
      "'http://127.0.0.1:8099/healthz'"
    printf '      interval: 5s\n      timeout: 3s\n      retries: 12\n      start_period: 5s\n'
  } >"$path"
}

project=""
cleanup() {
  local status=$?
  rm -f "$out/old/vars.sh"
  if [ -n "$project" ]; then
    # Either overlay is enough for `down`: a container whose service it does
    # not name goes as an orphan.
    local overlays=(-f "$out/overlay-old.yml")
    [ ! -f "$out/overlay-new.yml" ] || overlays=(-f "$out/overlay-new.yml")
    docker compose -p "$project" "${files[@]}" "${overlays[@]}" --profile apps \
      logs --no-color --timestamps >"$out/compose.log" 2>&1 || true
    mkdir -p "$out/workers"
    for id in $(docker ps -aq --filter "label=werft.installation=${EXECUTION_INSTALLATION_ID}"); do
      docker logs --timestamps "$id" >"$out/workers/${id}.log" 2>&1 || true
    done
    docker compose -p "$project" "${files[@]}" "${overlays[@]}" --profile apps \
      down -v --remove-orphans --rmi local >/dev/null 2>&1 || true
    # Named, so --rmi local keeps them: this checkout's builds.
    [ -n "$new_control_host" ] || docker image rm -f "werft-control-host:${project}-new" >/dev/null 2>&1 || true
    [ -n "$new_egress_proxy" ] || docker image rm -f "werft-egress-proxy:${project}-new" >/dev/null 2>&1 || true
    [ "${COMPAT_RESUME:-0}" != 1 ] || [ -n "$new_worker" ] ||
      docker image rm -f "werft-worker:${project}-new" >/dev/null 2>&1 || true
    ids="$(docker ps -aq --filter "label=werft.installation=${EXECUTION_INSTALLATION_ID}")"
    [ -z "$ids" ] || docker rm -f $ids >/dev/null 2>&1 || true
    ids="$(docker network ls -q --filter "label=werft.installation=${EXECUTION_INSTALLATION_ID}")"
    [ -z "$ids" ] || docker network rm $ids >/dev/null 2>&1 || true
    ids="$(docker volume ls -q --filter "label=${EXECUTION_VOLUME_LABEL_NAMESPACE:-werft}.installation=${EXECUTION_INSTALLATION_ID}")"
    [ -z "$ids" ] || docker volume rm -f $ids >/dev/null 2>&1 || true
  fi
  exit "$status"
}
trap cleanup EXIT

begin() {
  echo "== stage $1: $2" >&2
  echo "$1" >"$out/stage"
}

drive() {
  echo "== stage $1" >&2
  COMPAT_STAGE="$1" COMPAT_STATE="$out/state.json" COMPAT_OLD_WORKER="$COMPAT_OLD_WORKER" \
    COMPAT_NEW_WORKER="${worker_image:-$WORKER_IMAGE}" \
    env -u ANTHROPIC_API_KEY bun test ./tests/compat/upgrade.compat.ts --timeout 900000 \
    2>&1 | tee "$out/stage-$1.log"
  return "${PIPESTATUS[0]}"
}

started=$SECONDS
begin 1 "${COMPAT_OLD_CONTROL_HOST}"
# From v0.6.4 the old run.sh also lays its cleanup overlay on the stack, and
# that service runs the control-host image. Only the old overlay reads it: in
# `files`, stages 3 and 4 would take it for a role of this checkout.
old_only=()
# What that service mounts, as tests/e2e/run.sh makes it.
mkdir -p "$HOME/.config/werft-verify"
[ ! -f "$old/tests/e2e/compose.cleanup.yml" ] ||
  old_only=(-f tests/e2e/compose.cleanup.yml)
overlay "$old" "$COMPAT_OLD_CONTROL_HOST" "$COMPAT_OLD_EGRESS_PROXY" "$out/overlay-old.yml" \
  ${old_only[@]+"${old_only[@]}"}
# run.sh lays E2E_COMPOSE_OVERRIDE, then E2E_COMPOSE_CACHE, over its stack.
if [ -n "$old_mirror" ]; then
  overlays_old=(E2E_COMPOSE_OVERRIDE="$old_mirror" E2E_COMPOSE_CACHE="$out/overlay-old.yml")
else
  overlays_old=(E2E_COMPOSE_OVERRIDE="$out/overlay-old.yml")
fi
(cd "$old" && env E2E_UP_ONLY=1 E2E_OUT="$out/old" "${overlays_old[@]}" \
  tests/e2e/run.sh --conformance "$COMPAT_ENGINE")
# shellcheck disable=SC1091
. "$out/old/vars.sh"
# It holds the stack's API key; $out is uploaded as an artifact.
rm -f "$out/old/vars.sh"
project="${E2E_COMPOSE_PROJECT:?the old run.sh names its compose project}"
# A release from before setup links hands its stack a BOOTSTRAP_TOKEN and
# its run.sh names it E2E_BOOTSTRAP_TOKEN: the first owner is made from it the
# old way, and every stage logs in with the password it seeds.
if [ -z "${E2E_OWNER_SECRET:-}" ]; then
  export E2E_OWNER_SECRET="${E2E_BOOTSTRAP_TOKEN:?the old run.sh names no first owner}"
  env -u ANTHROPIC_API_KEY bun tests/compat/old-owner.ts
fi
# What stages 3 and 4 bring up, and the cleanup's view of the stack until
# then. An image not handed in is built by this checkout's own compose files.
[ -n "$new_control_host" ] || export API_IMAGE="werft-control-host:${project}-new"
[ -n "$new_egress_proxy" ] || export EGRESS_PROXY_IMAGE="werft-egress-proxy:${project}-new"
overlay "$root" "$new_control_host" "$new_egress_proxy" "$out/overlay-new.yml"
# Read whole first: a list cut short would leave a role on its old image.
new_roles="$(roles "$root")"
control_hosts=()
proxies=()
while read -r role service; do
  case "$role" in
    control-host) [ "$service" = migrate ] || control_hosts+=("$service") ;;
    egress-proxy) proxies+=("$service") ;;
  esac
done <<<"$new_roles"
# With no service named, `up` would bring up the whole project.
[ "${#control_hosts[@]}" -gt 0 ] && [ "${#proxies[@]}" -gt 0 ] ||
  { echo "compat: this checkout's stack names no control-host or no proxy service" >&2; exit 1; }
dc() {
  docker compose -p "$project" "${files[@]}" -f "$out/overlay-new.yml" --profile apps "$@"
}
# A service's running container, whichever checkout's files defined it.
container() {
  docker ps -q --filter "label=com.docker.compose.project=${project}" \
    --filter "label=com.docker.compose.service=$1" | sed -n 1p
}
fake_git="$(container fake-git)"
secrets="$(container secrets)"
if [ -n "$secrets" ]; then
  docker exec "$fake_git" cat /var/lib/fake-github/app-key.pem </dev/null |
    docker exec -i "$secrets" awslocal secretsmanager create-secret \
      --name werft/local/fake-github-app --secret-string file:///dev/stdin >/dev/null
  # The release left the repository out while its key was missing and reads
  # its settings again every 10 s; two reads bring it back everywhere.
  sleep 25
fi
drive 1
compat_owner_cookie() { env -u ANTHROPIC_API_KEY bun run tests/e2e/owner-cookie.ts; }
# The fake providers take any key.
placeholder_key=compat-placeholder-key
seeds=(repositories:sample-app)
case "$COMPAT_ENGINE" in
  claude_agent_sdk) seeds+=(connections:fake-messages=placeholder_key) ;;
esac
seed_credentials compat_owner_cookie "${seeds[@]}" -- \
  docker exec -i -e SEED_COOKIE "$fake_git" bun run packages/testkit/src/seed-credentials-main.ts \
  >"$out/seed.log" 2>&1 || { cat "$out/seed.log" >&2; exit 1; }

begin 2 "migrate of ${new_control_host:-this checkout}"
built=()
[ -n "$new_control_host" ] || built+=(migrate api)
[ -n "$new_egress_proxy" ] || built+=("${proxies[@]}")
[ "${#built[@]}" = 0 ] || dc build "${built[@]}" >"$out/build.log" 2>&1 ||
  { tail -50 "$out/build.log" >&2; exit 1; }
migrate() {
  dc run --rm --no-deps migrate >"$out/migrate.log" 2>&1 ||
    { tail -50 "$out/migrate.log" >&2; exit 1; }
  echo migrate >>"$out/applied"
}
servers_down=""
stops_first="$(bun tests/compat/upgrade-order.ts stops-first \
  "$old/packages/db/migrations" packages/db/migrations)"
if [ -n "$stops_first" ]; then
  echo "== api, slack and scheduler stop before the migrate:" $stops_first >&2
  export COMPAT_STOPS_FIRST=1
  drive 2
  dc stop api slack scheduler >"$out/stop-old.log" 2>&1 ||
    { tail -50 "$out/stop-old.log" >&2; exit 1; }
  for service in api slack scheduler; do
    [ -z "$(container "$service")" ] ||
      { echo "compat: the old ${service} still runs before the migrate" >&2; exit 1; }
  done
  servers_down=1
  migrate
else
  migrate
  # A release from before 0417, whose owner role had writes of its own (a
  # connection's key, not a repository's), finds no owner now and refuses
  # them until stage 4 replaces it. A later one takes the write; the value is
  # the placeholder the seed stored, so the connection's key stays as it was.
  # The cookie goes on stdin, not in a process listing.
  expected="$(bun tests/compat/upgrade-order.ts owner-write "$old/packages/db/migrations")"
  answered="$(compat_owner_cookie | sed 's/^/cookie: /' |
    curl -sS -o /dev/null -w '%{http_code}' -X POST -H @- \
      -H 'content-type: application/json' -H 'x-requested-with: werft-web' \
      -H "idempotency-key: compat-after-migrate-$project" \
      --data '{"value":"compat-placeholder-key"}' \
      "$E2E_API_URL/v1/installation/settings/connections/fake-messages/credential")"
  [ "$answered" = "$expected" ] ||
    { echo "compat: the old release answered $answered, not $expected, to the first owner's settings write after the migrate" >&2; exit 1; }
  drive 2
fi

proxy_undriven=""
upgrade_proxy() {
  begin 3 "the proxy of ${new_egress_proxy:-this checkout}"
  # An upgrade applies the release's deployment config as a whole, so the
  # proxy takes this checkout's settings with its image.
  dc up -d --no-deps --wait "${proxies[@]}" >"$out/up-proxy.log" 2>&1 ||
    { tail -50 "$out/up-proxy.log" >&2; exit 1; }
  echo egress-proxy >>"$out/applied"
  if [ -n "$servers_down" ]; then proxy_undriven=1; else drive 3; fi
}

upgrade_control_host() {
  begin 4 "every control-host role of ${new_control_host:-this checkout}"
  dc up -d --no-deps --wait "${control_hosts[@]}" >"$out/up-new.log" 2>&1 ||
    { tail -50 "$out/up-new.log" >&2; exit 1; }
  echo control-host >>"$out/applied"
  # The recreated api has a new ephemeral port.
  export E2E_API_URL="http://127.0.0.1:$(dc port api 3000 | sed 's/.*://')"
  servers_down=""
  [ -z "$proxy_undriven" ] || drive 3
  drive 4
}

# The proxy and the control-host go up in the order CHANGELOG.md tells an
# operator; with none told, the proxy first.
# upgrade-order.ts says which and why; no told order is no failure.
first="$(bun tests/compat/upgrade-order.ts first CHANGELOG.md)"
case "$first" in
  control-host) upgrade_control_host; upgrade_proxy ;;
  egress-proxy) upgrade_proxy; upgrade_control_host ;;
  *) echo "compat: upgrade-order.ts named no first part ('${first}')" >&2; exit 1 ;;
esac

if [ "${COMPAT_RESUME:-0}" = 1 ]; then
  begin 5 "a checkpoint that thinks and runs a tool, on the old worker"
  drive 5

  begin 6 "every launch on the worker image of ${new_worker:-this checkout}"
  worker_image="$new_worker"
  workers_built=()
  while read -r role service; do
    [ "$role" != worker ] || workers_built+=("$service")
  done <<<"$new_roles"
  if [ -z "$new_worker" ]; then
    export WORKER_IMAGE="werft-worker:${project}-new"
    overlay "$root" "$new_control_host" "$new_egress_proxy" "$out/overlay-resume.yml"
    docker compose -p "$project" "${files[@]}" -f "$out/overlay-resume.yml" --profile apps \
      build "${workers_built[@]}" >"$out/build-worker.log" 2>&1 ||
      { tail -50 "$out/build-worker.log" >&2; exit 1; }
  else
    overlay "$root" "$new_control_host" "$new_egress_proxy" "$out/overlay-resume.yml"
  fi
  # What each image says it is, as images.yml records it beside its digest.
  image_runtime() {
    docker run --rm -i --network none --entrypoint bun "$1" \
      run apps/worker/src/image-runtime.ts <<<'{}' | jq -ce 'del(.profiles)'
  }
  old_runtime="$(image_runtime "$COMPAT_OLD_WORKER")" ||
    { echo "compat: the old worker image prints no runtime" >&2; exit 1; }
  new_runtime="$(image_runtime "${new_worker:-$WORKER_IMAGE}")" ||
    { echo "compat: the new worker image prints no runtime" >&2; exit 1; }
  jq -n --argjson old "$old_runtime" --argjson new "$new_runtime" \
    '{old: $old, new: $new}' >"$out/builds.json"
  # The candidate the release would record: the old build, unless it is the
  # new one's own.
  WORKER_IMAGE_RUNTIME="$(jq -c '
    if .old.engine == .new.engine
      and [.old.sdkVersion, .old.cliVersion] != [.new.sdkVersion, .new.cliVersion]
    then .new + {restorableRuntimes: [{sdkVersion: .old.sdkVersion, cliVersion: .old.cliVersion}]}
    else .new end' "$out/builds.json")"
  export WORKER_IMAGE_RUNTIME
  docker compose -p "$project" "${files[@]}" -f "$out/overlay-resume.yml" --profile apps \
    up -d --no-deps --wait "${control_hosts[@]}" >"$out/up-resume.log" 2>&1 ||
    { tail -50 "$out/up-resume.log" >&2; exit 1; }
  echo worker >>"$out/applied"
  export E2E_API_URL="http://127.0.0.1:$(dc port api 3000 | sed 's/.*://')"
  drive 6
fi

# What the run brought up, as it did, against what CHANGELOG.md tells.
bun tests/compat/upgrade-order.ts check CHANGELOG.md "$out/applied" >&2
echo "compat: passed in $((SECONDS - started))s" >&2
