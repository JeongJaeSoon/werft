#!/usr/bin/env bash
# The alpha e2e, as one command
#
#   tests/e2e/run.sh
#
# Builds the api, scheduler and worker images from this checkout, starts the
# product compose stack (`apps` profile) on the fake Messages API
# (infra/compose.fake-model.yml — the stack docs/quickstart.md starts with
# `--fake-model`) under a project of its own with ephemeral loopback ports
# (tests/e2e/compose.yml), issues an API key with the key CLI, stores the
# imported settings' keys as the first owner (scripts/lib/seed-credentials.sh),
# saves the stack's execution settings as that owner, then runs
# tests/e2e against the public HTTP API. The run record (command, tested
# SHA, image ids, SDK and Claude Code versions), the test output with its
# pass/skip list, compose logs and every worker container's log land in
# E2E_OUT (default: a fresh temp dir).
#
# E2E_UP_ONLY=1 stops before the tests and keeps the stack, writing the
# variables the suite reads to $E2E_OUT/vars.sh: source it and run
# `bun test ./tests/e2e/alpha-path.e2e.ts` to iterate against the same
# stack. The file is named outside Bun's `*.test.ts` rule so `bun run test`
# never collects it: without a stack it has nothing to talk to.
#
#   tests/e2e/run.sh --shard 1|2|3
#
# One third of the scripted suites on a stack of its own: CI's `e2e` matrix.
#
#   tests/e2e/run.sh --compose-scenes
#
# tests/compose-scenes in place of the suites, for CI's `compose-scenes`
# (tests/compose-scenes/run.sh, which checks the teardown after).
#
#   tests/e2e/run.sh --otel-ingest
#
# tests/otel-ingest on a stack with trace export on, to a collector that
# writes to $E2E_OUT/otel, and the conversation runtime on: CI's `otel-ingest`.
#
# Needs Docker Engine 28+ (the worker network's isolated gateway mode) and
# bun. Leaves nothing behind unless E2E_KEEP=1: the compose project, the
# worker containers, networks and volumes the scheduler made for this run's
# installation id, and the four images are removed on exit.
#
#   tests/e2e/run.sh --real-model
#
# The same stack against the real Messages API: no fake overlay, so the API
# migrate imports tests/fixtures/settings/real-model.json and the run stores
# ANTHROPIC_API_KEY as its connection's key, on stdin to the seed step and in
# no argument; infra/compose.real-model.yml caps what the run can
# spend (`scripts/local.sh up` starts the same overlay), and
# tests/e2e/real-model.e2e.ts runs in place of the scripted suites. The key
# comes from the shell or, failing that, the repository's .env. Without
# a key it stops before touching Docker, and it fails if the key's value
# turns up anywhere in E2E_OUT. Paid calls, so no CI job runs it.
#
#   tests/e2e/run.sh --local-model
#
# The same suite against the Ollama on this machine instead: migrate imports
# tests/fixtures/settings/local-model.json, whose two connections call Ollama
# directly and through a LiteLLM proxy (infra/compose.local-model.yml), and the suite runs once on
# each. Needs Ollama on localhost:11434 with gemma4:26b-mlx pulled; nothing
# is paid.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
. scripts/lib/real-model-key.sh
. scripts/lib/seed-credentials.sh
. scripts/lib/setup-link-token.sh
. tests/e2e/fetch-retry.sh

settings_values() {
  sed -n "s/^ *\"$1\": \"\(.*\)\",\{0,1\}\$/\1/p" "$2" | sort -u
}
# Every model the settings document's connections offer, one per line.
# (each connection's "models" list sits on one line in the fixtures).
settings_models() {
  sed -n 's/^ *"models": \[\(.*\)\],\{0,1\}$/\1/p' "$1" | tr ',' '\n' |
    sed 's/^ *"//; s/" *$//' | grep -v '^$' | sort -u
}

real_model=""
model_overlay=infra/compose.fake-model.yml
local_model=""
# E2E_MODEL_MODE is set here alone, over whatever the shell (say, a sourced
# vars.sh of another run) left: tests/e2e/real-model.e2e.ts picks its
# connections from it. A model run sets the session cost limit itself and
# saves it as the owner (execution settings, below), so the suite compares the
# session's limit with what the stack was given rather than a default.
conformance=""
shard=""
scenes=""
otel=""
case "$*" in
  "") unset E2E_MODEL_MODE ;;
  "--shard 1"|"--shard 2"|"--shard 3") unset E2E_MODEL_MODE; shard="${2}" ;;
  --compose-scenes) unset E2E_MODEL_MODE; scenes=1 ;;
  --otel-ingest) unset E2E_MODEL_MODE; otel=1 ;;
  "--conformance claude_agent_sdk")
    # The engine-parametrized suite (tests/conformance) on the same stack
    # lifecycle: one engine's worker image, its fake provider, the scripted
    # prompts.
    unset E2E_MODEL_MODE
    conformance="${2}"
    # Low enough that one scripted reply with a large usage spends it
    # (tests/conformance/budget.conformance.ts), high enough that the other
    # scenarios' replies never do, and above what two calls reserve at their
    # opens. One call reserves its request's bytes as prompt tokens at the
    # dearest cache write plus its whole cap of output: 2.74 dollars measured
    # on claude_agent_sdk (463,621 bytes, 64,000 output tokens). A call cut
    # before its answer began keeps that reserve while its attempt lives, so
    # the turn after lifecycle's interrupt opens with two held, 5.49 dollars;
    # 8 leaves room for a request half again as large.
    export SESSION_COST_LIMIT_USD="${SESSION_COST_LIMIT_USD:-8}" ;;
  --real-model) real_model=1; model_overlay=infra/compose.real-model.yml; export E2E_MODEL_MODE=real
    export SESSION_COST_LIMIT_USD="${SESSION_COST_LIMIT_USD:-3}" ;;
  --local-model) local_model=1; model_overlay=infra/compose.local-model.yml; export E2E_MODEL_MODE=local
    export SESSION_COST_LIMIT_USD="${SESSION_COST_LIMIT_USD:-25}" ;;
  *) echo "usage: tests/e2e/run.sh [--shard 1|2|3 | --compose-scenes | --otel-ingest | --real-model | --local-model | --conformance <runtime_kind>]" >&2; exit 2 ;;
esac
# The shared worker network is for load runs: its workers reach each other,
# so no suite that relies on network isolation between sessions runs there.
if [ -n "${E2E_EXECUTION_SHARED_NETWORK:-}" ] && [ "${E2E_UP_ONLY:-0}" != 1 ]; then
  echo "e2e: E2E_EXECUTION_SHARED_NETWORK is for E2E_UP_ONLY=1 load runs; the suites need a network per worker; nothing was started" >&2
  exit 2
fi
if [ -n "$local_model" ]; then
  tags_status=0
  tags="$(curl -sf -m 5 http://127.0.0.1:11434/api/tags)" || tags_status=$?
  if [ "$tags_status" = 7 ]; then
    echo "e2e --local-model: no Ollama on 127.0.0.1:11434; nothing was started" >&2
    exit 2
  elif [ "$tags_status" != 0 ]; then
    echo "e2e --local-model: Ollama on 127.0.0.1:11434 did not answer /api/tags (curl exit ${tags_status}); nothing was started" >&2
    exit 2
  fi
  # Every Ollama model the two routes call: the settings' models less the
  # names LiteLLM serves, and what LiteLLM maps those to.
  litellm_names="$(sed -n 's/^ *- model_name: //p' infra/local-model/litellm.yaml)"
  for model in $(
    {
      settings_models tests/fixtures/settings/local-model.json | grep -vxF "$litellm_names"
      sed -n 's/^ *model: ollama_chat\///p' infra/local-model/litellm.yaml
    } | sort -u
  ); do
    case "$model" in *:*) pulled="$model" ;; *) pulled="$model:latest" ;; esac
    case "$tags" in *"\"name\":\"$pulled\""*) ;; *)
      echo "e2e --local-model: $model is not pulled in Ollama; run \`ollama pull $model\`; nothing was started" >&2
      exit 2 ;;
    esac
  done
  # Ollama takes any key; LiteLLM's master key only has to match between the
  # proxy and the API, so a fresh one per run unless the caller set one.
  export LOCAL_OLLAMA_API_KEY="${LOCAL_OLLAMA_API_KEY:-ollama-local}"
  if [ -z "${LITELLM_MASTER_KEY:-}" ]; then
    master_key="$(openssl rand -hex 16 2>/dev/null)" || master_key=""
    if [ -z "$master_key" ]; then
      echo "e2e --local-model: could not generate LITELLM_MASTER_KEY with openssl; nothing was started" >&2
      exit 2
    fi
    export LITELLM_MASTER_KEY="sk-local-${master_key}"
  fi
fi
if [ -n "$real_model" ]; then
  key_status=0
  real_model_key_from_dotenv || key_status=$?
  if [ "$key_status" = 2 ]; then
    echo "e2e --real-model: invalid ANTHROPIC_API_KEY quoting in ${AGENT_PLATFORM_DOTENV:-.env}; nothing was started" >&2
    exit 2
  elif [ "$key_status" != 0 ]; then
    # Never a quiet fallback to the scripted fake: that run would pass and
    # prove nothing about the real model.
    echo "e2e --real-model: ANTHROPIC_API_KEY is unset or empty in the shell and .env; nothing was started" >&2
    exit 2
  fi
fi
# E2E_SLACK=1, with E2E_UP_ONLY=1, for a load run's chat scene
# (scripts/seat-load): the mock Slack and the conversation runtime join the
# stack, and vars.sh carries the mock's loopback address as E2E_SLACK_URL.
slack_files=()
if [ -n "${E2E_SLACK:-}" ]; then
  slack_files=(-f infra/compose.mock-slack.yml -f infra/compose.conversation-runtime.yml -f tests/e2e/compose.slack.yml)
fi

if [ -z "${DOCKER_HOST:-}" ] && [ -S "$HOME/.docker/run/docker.sock" ]; then
  export DOCKER_HOST="unix://$HOME/.docker/run/docker.sock"
fi

run_id="$(od -An -N5 -tx1 /dev/urandom | tr -d ' \n')"
project="e2e-${run_id}"
out="${E2E_OUT:-$(mktemp -d "${TMPDIR:-/tmp}/e2e.XXXXXX")}"
mkdir -p "$out/workers"
# What a later teardown check names (tests/compose-scenes/run.sh).
echo "$project" >"$out/project"

# --otel-ingest: trace export on, to the collector of tests/otel-ingest,
# and the conversation runtime on with a bearer of this run's own. Only this
# stack's; the compose defaults stay as they are.
otel_files=()
if [ -n "$otel" ]; then
  otel_files=(-f infra/compose.conversation-runtime.yml -f tests/otel-ingest/compose.yml)
  mkdir -p "$out/otel"
  OTEL_INGEST_OUT="$(cd "$out/otel" && pwd)"
  OTEL_INGEST_USER="$(id -u):$(id -g)"
  CONVERSATION_RUNTIME_TOKEN="otel-ingest-$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  export OTEL_INGEST_OUT OTEL_INGEST_USER CONVERSATION_RUNTIME_TOKEN
  export OTEL_TRACES_EXPORTER=otlp
  export OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
  export TRACE_INGEST_URL=http://api:4319
fi

# The project name, which stack-cleanup requires: no other stack has it.
export EXECUTION_INSTALLATION_ID="$project"
export API_IMAGE="werft-control-host:${project}"
export WORKER_IMAGE="werft-worker:${project}"
export EGRESS_PROXY_IMAGE="werft-egress-proxy:${project}"
# The seed of the first owner's password, for tests/e2e/client.ts; no
# container sees it.
export E2E_OWNER_SECRET="$(openssl rand -hex 24)"
label="werft.installation=${EXECUTION_INSTALLATION_ID}"
volume_label="${EXECUTION_VOLUME_LABEL_NAMESPACE:-werft}.installation=${EXECUTION_INSTALLATION_ID}"
# E2E_COMPOSE_OVERRIDE: one more overlay after ours; CI passes
# tests/e2e/compose.ci-mirror.yml to pull from its image mirror.
# E2E_COMPOSE_CACHE: one more after that; CI passes
# tests/e2e/compose.ci-cache.yml to read main's image build cache.
dc() {
  docker compose -p "$project" -f infra/compose.yml -f tests/e2e/compose.yml \
    -f tests/e2e/compose.cleanup.yml ${slack_files[@]+"${slack_files[@]}"} \
    ${otel_files[@]+"${otel_files[@]}"} -f "$model_overlay" \
    ${E2E_COMPOSE_OVERRIDE:+-f "$E2E_COMPOSE_OVERRIDE"} \
    ${E2E_COMPOSE_CACHE:+-f "$E2E_COMPOSE_CACHE"} --profile apps "$@"
}

events_pid=""
cleanup() {
  local status=$?
  dc logs --no-color --timestamps >"$out/compose.log" 2>&1 || true
  if [ "${E2E_KEEP:-0}" = 1 ]; then
    echo "kept: compose project ${project}, installation ${EXECUTION_INSTALLATION_ID}" >&2
  else
    dc down -v --remove-orphans --rmi local >/dev/null 2>&1 || true
    local ids
    ids="$(docker ps -aq --filter "label=${label}")"
    [ -z "$ids" ] || docker rm -f $ids >/dev/null 2>&1 || true
    ids="$(docker network ls -q --filter "label=${label}")"
    [ -z "$ids" ] || docker network rm $ids >/dev/null 2>&1 || true
    ids="$(docker volume ls -q --filter "label=${volume_label}")"
    [ -z "$ids" ] || docker volume rm -f $ids >/dev/null 2>&1 || true
    docker image rm "$API_IMAGE" "$WORKER_IMAGE" "$EGRESS_PROXY_IMAGE" \
      >/dev/null 2>&1 || true
  fi
  # Stopping the event stream ends the loop; each `docker logs -f` ends with
  # its container, which is gone by now unless the stack is kept.
  [ -z "$events_pid" ] || kill "$events_pid" 2>/dev/null || true
  [ "${E2E_KEEP:-0}" = 1 ] || wait 2>/dev/null || true
  if [ -n "$real_model" ]; then
    # The pattern goes in through a builtin and a pipe, never an argument,
    # and only file names come out.
    local leaked restore_xtrace=""
    case $- in *x*) restore_xtrace=1; set +x ;; esac
    leaked="$(grep -rlF -D skip -f <(printf '%s\n' "$ANTHROPIC_API_KEY") "$out" || true)"
    [ -z "$restore_xtrace" ] || set -x
    if [ -n "$leaked" ]; then
      echo "e2e --real-model: ANTHROPIC_API_KEY's value is in the record:" >&2
      echo "$leaked" >&2
      [ "$status" != 0 ] || status=1
    fi
  fi
  # What the fake MCP server issues carries a prefix
  # (packages/testkit/src/fake-oauth.ts). The record, logs of removed worker
  # containers included, holds none; only file names come out.
  local issued
  issued="$(grep -rlE -D skip 'fm[ocrs]_[A-Za-z0-9_-]{16,}' "$out" || true)"
  if [ -n "$issued" ]; then
    echo "e2e: a value the fake MCP server issued is in the record:" >&2
    echo "$issued" >&2
    [ "$status" != 0 ] || status=1
  fi
  echo "e2e record: $out" >&2
  exit "$status"
}
trap cleanup EXIT

docker_version="$(docker version --format '{{.Server.Version}}')"
echo "== docker engine ${docker_version} (28+ required)" >&2

# The scheduler removes a worker container when it exits, so its log goes
# with it; follow each one from the moment it starts (docs/quickstart.md
# shows the same for a local stack).
# Through a fifo so that killing `docker events` alone ends the loop too.
mkfifo "$out/.events"
docker events --filter "label=${label}" --filter type=container --filter event=start \
  --format '{{.Actor.ID}} {{index .Actor.Attributes "name"}}' >"$out/.events" &
events_pid=$!
while read -r id name; do
  docker logs -f --timestamps "$id" >"$out/workers/${name}.log" 2>&1 &
done <"$out/.events" &

echo "== build + up (${project})" >&2
# docs/quickstart.md's `up -d --build`, plus the overlay and project above,
# in its two halves: the transfers may be tried again, the start never is.
# Pulled are the services whose image nothing here builds; the scheduler and
# the others that run the api's image are left to `up`, which finds it built
# (`pull --ignore-buildable` would look for that image in a registry).
registry_services=()
while IFS= read -r service; do
  registry_services+=("$service")
done < <(dc config --format json | jq -r '
  [.services[] | select(.build) | .image] as $built
  | .services | to_entries[]
  | select((.value.build | not) and (.value.image as $i | $built | index($i) | not))
  | .key')
fetch_retried "$out/build-stack.log" dc build &&
  { [ "${#registry_services[@]}" = 0 ] ||
    fetch_retried "$out/pull.log" dc pull "${registry_services[@]}"; } ||
  { tail -50 "$out/build-stack.log" "$out/pull.log" >&2 2>/dev/null; exit 1; }
dc up -d >"$out/up.log" 2>&1 || { tail -50 "$out/up.log" >&2; exit 1; }

echo "== key" >&2
api_key="$(dc exec -T api bun run apps/control-host/src/cli/keys.ts create e2e-owner \
  --scopes sessions:read,sessions:write,sessions:approve,sessions:control,sessions:recover)"

image_id() { docker image inspect --format '{{.Id}}' "$1"; }
sha="$(git rev-parse HEAD)"
dirty="$(git status --porcelain | wc -l | tr -d ' ')"
claude_version="$(dc logs --no-color worker 2>/dev/null | sed -n 's/.*| //p' | tail -1)"
sdk_version="$(sed -n 's/.*"@anthropic-ai\/claude-agent-sdk": "\([^"]*\)".*/\1/p' \
  packages/adapters/runtimes/claude/package.json)"
{
  echo "command: tests/e2e/run.sh${real_model:+ --real-model}${local_model:+ --local-model}${conformance:+ --conformance ${conformance}}${shard:+ --shard ${shard}}${scenes:+ --compose-scenes}${otel:+ --otel-ingest}"
  echo "tested_sha: ${sha} (uncommitted paths: ${dirty})"
  echo "docker_engine: ${docker_version}"
  echo "api_image: ${API_IMAGE} $(image_id "$API_IMAGE")"
  echo "worker_image: ${WORKER_IMAGE} $(image_id "$WORKER_IMAGE")"
  echo "egress_proxy_image: ${EGRESS_PROXY_IMAGE} $(image_id "$EGRESS_PROXY_IMAGE")"
  echo "claude_agent_sdk: ${sdk_version}"
  echo "claude_code: ${claude_version}"
  if [ -n "$real_model" ]; then
    echo "model: $(settings_models tests/fixtures/settings/real-model.json)"
    echo "provider_endpoint: $(settings_values endpoint tests/fixtures/settings/real-model.json)"
  fi
  if [ -n "$real_model$local_model" ]; then
    echo "session_cost_limit_usd: ${SESSION_COST_LIMIT_USD}"
  fi
  if [ -n "$local_model" ]; then
    echo "ollama: $(curl -s http://127.0.0.1:11434/api/version)"
    echo "models: $(settings_models tests/fixtures/settings/local-model.json | paste -sd, -)"
    echo "provider_endpoints: $(settings_values endpoint tests/fixtures/settings/local-model.json | paste -sd, -)"
  fi
} | tee "$out/record.txt" >&2

export E2E_API_URL="http://127.0.0.1:$(dc port api 3000 | sed 's/.*://')"
export E2E_API_KEY="$api_key"
# Every suite signs in as the first owner to release its agent on the
# stack's connection (tests/e2e/client.ts e2eStack): a session runs a release.
# The owner comes from the one setup link this fresh stack issues.
E2E_SETUP_TOKEN="$(setup_link_token "$E2E_OWNER_EMAIL" dc exec -T api)" ||
  { echo "e2e: the API issued no setup link" >&2; exit 1; }
export E2E_SETUP_TOKEN="${E2E_SETUP_TOKEN##*#setup=}"
if [ -z "$real_model$local_model" ]; then
  export E2E_MESSAGES_URL="http://127.0.0.1:$(dc port fake-messages 4011 | sed 's/.*://')"
  export E2E_FAKE_MCP_URL="http://127.0.0.1:$(dc port fake-mcp 4021 | sed 's/.*://')"
fi
if [ -n "${E2E_SLACK:-}" ]; then
  export E2E_SLACK_URL="http://127.0.0.1:$(dc port mock-slack 4020 | sed 's/.*://')"
fi

echo "== stored keys" >&2
# The imported settings mark every key `"stored": true`: set them as the
# first owner, through the console's routes, before any suite runs.
e2e_owner_cookie() { env -u ANTHROPIC_API_KEY bun run tests/e2e/owner-cookie.ts; }
seeds=(repositories:sample-app)
if [ -n "$real_model" ]; then
  seeds+=(connections:anthropic=ANTHROPIC_API_KEY)
elif [ -n "$local_model" ]; then
  seeds+=(connections:ollama=LOCAL_OLLAMA_API_KEY connections:litellm=LITELLM_MASTER_KEY)
else
  # The fake providers take any key.
  placeholder_key=local-placeholder-key
  seeds+=(connections:fake-messages=placeholder_key connections:fake-decisions=placeholder_key)
fi
seed_credentials e2e_owner_cookie "${seeds[@]}" -- \
  dc exec -T -e SEED_COOKIE fake-git bun run packages/testkit/src/seed-credentials-main.ts \
  >"$out/seed.log" 2>&1 || { cat "$out/seed.log" >&2; exit 1; }

echo "== execution settings" >&2
# The worker idle time is the console's: 120 s here, the reasons in
# tests/e2e/compose.yml. A load run (scripts/seat-load) exports its own.
# The mode's cost limit, the real model's turn time and the conformance
# approvals' wait are the console's too.
settings="\"worker_idle_sec\":${WORKER_IDLE_TIMEOUT_SEC:-120}"
if [ -n "${SESSION_COST_LIMIT_USD:-}" ]; then
  settings+=",\"session_cost_limit_usd\":${SESSION_COST_LIMIT_USD}"
fi
if [ -n "$real_model" ]; then
  settings+=",\"max_turn_seconds\":${MAX_TURN_SECONDS:-600}"
fi
if [ -n "$conformance" ]; then
  # A pending approval waits 30 minutes by default, too long for a
  # scenario: they answer within seconds, and the expiry scenario ends in
  # about a minute and a half.
  settings+=",\"pending_request_ttl_sec\":90"
fi
# shellcheck source=../../scripts/lib/scheduler-pass.sh
. scripts/lib/scheduler-pass.sh
{ e2e_owner_cookie | env -u ANTHROPIC_API_KEY bun run \
  scripts/lib/execution-settings.ts "$E2E_API_URL" "{${settings}}" &&
  wait_scheduler_pass dc exec -T scheduler; } >"$out/execution-settings.log" 2>&1 ||
  { cat "$out/execution-settings.log" >&2; exit 1; }
export CONFORMANCE_RUNTIME_KIND="$conformance"
# Lets a scenario read this stack's container logs and no other stack's.
export E2E_COMPOSE_PROJECT="$project"
if [ "${E2E_UP_ONLY:-0}" = 1 ]; then
  export E2E_KEEP=1
  # Holds the API key, so only here and never in a CI artifact.
  export -p | grep -E ' (E2E_[A-Z_]*|CONFORMANCE_RUNTIME_KIND|DOCKER_HOST|EXECUTION_INSTALLATION_ID|SESSION_COST_LIMIT_USD|[A-Z_]+_IMAGE|WORKER_IMAGE_PREVIOUS)=' >"$out/vars.sh"
  echo "stack up: source $out/vars.sh" >&2
  exit 0
fi

echo "== tests/e2e" >&2
set +e
if [ -n "$conformance" ]; then
  suites=(./tests/conformance/*.conformance.ts)
elif [ -n "$real_model$local_model" ]; then
  suites=(./tests/e2e/real-model.e2e.ts)
elif [ -n "$scenes" ]; then
  suites=(./tests/compose-scenes/*.scene.ts)
elif [ -n "$otel" ]; then
  suites=(./tests/otel-ingest/*.scene.ts)
else
  # The MCP suites first: the other suites leave their sessions holding
  # every execution slot.
  case "$shard" in
    "") suites=(./tests/e2e/workspace-mcp.e2e.ts ./tests/e2e/alpha-path.e2e.ts ./tests/e2e/db-outage.e2e.ts ./tests/e2e/pause-coverage.e2e.ts ./tests/e2e/workspace-loss.e2e.ts ./tests/e2e/skill-repository.e2e.ts ./tests/e2e/judgment-usage.e2e.ts) ;;
    # Each file in exactly one shard (tests/e2e/real-model.test.ts), split by
    # run time.
    1) suites=(./tests/e2e/alpha-path.e2e.ts) ;;
    2) suites=(./tests/e2e/workspace-mcp.e2e.ts ./tests/e2e/workspace-loss.e2e.ts) ;;
    3) suites=(./tests/e2e/db-outage.e2e.ts ./tests/e2e/pause-coverage.e2e.ts ./tests/e2e/skill-repository.e2e.ts ./tests/e2e/judgment-usage.e2e.ts) ;;
  esac
fi
# A path that names no file would make bun test match nothing for it and
# still exit 0 (a missing space once glued two paths, and two suites did not run).
for suite in "${suites[@]}"; do
  [ -f "$suite" ] || { echo "e2e: no such suite: $suite" >&2; exit 1; }
done
# The suites drive the public API and never need the provider key.
env -u ANTHROPIC_API_KEY bun test "${suites[@]}" --timeout 900000 \
  --reporter=junit --reporter-outfile="$out/junit.xml" 2>&1 | tee "$out/test.log"
status="${PIPESTATUS[0]}"
set -e
# Bun exits 0 when every test skipped, which is what a missing variable
# looks like; so the run passes on the counts, not on the exit code alone.
count() { sed -n "s/^ *\([0-9][0-9]*\) $1\$/\1/p" "$out/test.log" | tail -1; }
pass="$(count pass)"
skip="$(count skip)"
fail="$(count fail)"
{
  echo "tests: pass=${pass:-?} skip=${skip:-0} fail=${fail:-?}"
  echo "skipped:"
  grep -E '^\(skip\)' "$out/test.log" || echo "  (none)"
  # Bun prints only failures when not on a terminal; the junit file names
  # every test that ran, with its time in seconds.
  echo "ran:"
  sed -n 's/.*<testcase name="\([^"]*\)" classname="\([^"]*\)" time="\([^"]*\)".*/  \2 > \1 (\3s)/p' \
    "$out/junit.xml" 2>/dev/null || true
} | tee -a "$out/record.txt" >&2
[ "$status" = 0 ] || exit "$status"
# The conformance suite skips a scenario an engine lacks the capability for,
# under a name that says so (tests/conformance/engine.ts `scenario`); any
# other skip is a missing variable or a disabled test.
declared=0
if [ -n "$conformance" ]; then
  # Bun prints no `(skip)` line off a terminal; the junit file marks each
  # skipped testcase with a <skipped> child. A declared name on a test that ran
  # is as wrong as a skip without the name, so both are counted apart.
  declared="$(awk '
    /<testcase / { marked = ($0 ~ /\[declared skip: /) }
    /<skipped/ && marked { n++ }
    END { print n + 0 }
  ' "$out/junit.xml")"
  grep -o '<testcase name="[^"]*\[declared skip: [^"]*"' "$out/junit.xml" |
    sed 's/<testcase name=/declared skip: /' | tee -a "$out/record.txt" >&2 || true
  marked="$(grep -c '<testcase name="[^"]*\[declared skip: ' "$out/junit.xml" || true)"
  [ "$marked" = "$declared" ] || { echo "e2e: ${marked} test(s) named as a declared skip, ${declared} skipped" >&2; exit 1; }
fi
[ "${skip:-0}" = "$declared" ] || { echo "e2e: ${skip} test(s) skipped, ${declared} declared" >&2; exit 1; }
[ "${pass:-0}" -gt 0 ] || { echo "e2e: nothing passed" >&2; exit 1; }
