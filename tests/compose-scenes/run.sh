#!/usr/bin/env bash
# CI's compose-scenes: tests/e2e/run.sh --compose-scenes builds the images,
# starts the compose stack on the fake model, runs tests/compose-scenes and
# tears the stack down; then this checks that the teardown left nothing of the
# run (no container, network or volume of its project or installation) and
# runs the teardown scripts' own tests (scripts/verify/teardown.test.sh).
#
#   E2E_OUT=<dir> tests/compose-scenes/run.sh
set -uo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
out="${E2E_OUT:?E2E_OUT names the run record directory}"

status=0
tests/e2e/run.sh --compose-scenes || status=$?

echo "== compose-scenes: teardown" >&2
began=$SECONDS
project="$(cat "$out/project" 2>/dev/null)"
if [ -z "$project" ]; then
  echo "compose-scenes: run.sh named no project; nothing to check" >&2
  exit 1
fi
left=""
for filter in "label=com.docker.compose.project=${project}" "label=werft.installation=${project}"; do
  left+="$(docker ps -aq --filter "$filter")$(docker network ls -q --filter "$filter")"
done
left+="$(docker volume ls -q --filter "label=com.docker.compose.project=${project}")"
left+="$(docker volume ls -q --filter "label=${EXECUTION_VOLUME_LABEL_NAMESPACE:-werft}.installation=${project}")"
if [ -n "$left" ]; then
  echo "compose-scenes: the teardown of ${project} left:" >&2
  docker ps -a --filter "label=com.docker.compose.project=${project}" >&2
  docker ps -a --filter "label=werft.installation=${project}" >&2
  docker network ls --filter "label=werft.installation=${project}" >&2
  docker volume ls --filter "label=com.docker.compose.project=${project}" >&2
  status=1
else
  echo "ok: no container, network or volume of ${project} is left"
fi
bash scripts/verify/teardown.test.sh || status=1
echo "teardown took $((SECONDS - began))s"
exit "$status"
