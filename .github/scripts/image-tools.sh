#!/usr/bin/env bash
# The worker image's own tools, as a session has them: `image-tools.sh <image>`.
# image-smoke.sh runs it for the worker. Two containers of the image: one with
# a session's limits and no route off its network, and the egress proxy it
# reaches the public package registries through.
set -euo pipefail

image="$1"
here="$(cd "$(dirname "$0")" && pwd)"

# Named for this run, so cleanup never touches anything else on the daemon.
run="werft-image-tools-$$-${RANDOM}"
cleanup() {
  docker stop -t 1 "$run-proxy" >/dev/null 2>&1 || true
  docker rm -v "$run-proxy" >/dev/null 2>&1 || true
  docker network rm "$run" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker network create --internal "$run" >/dev/null
# Where the repository has them, so their relative imports find /app's sources.
# The proxy's own is the checkout's: the worker image holds no other app.
scripts=/app/.github/scripts
docker create --name "$run-proxy" -v "$here/image-tools-proxy.ts:$scripts/proxy.ts:ro" \
  -v "$here/../../apps/egress-proxy/src:/app/apps/egress-proxy/src:ro" \
  "$image" bun "$scripts/proxy.ts" >/dev/null
docker network connect --alias egress-proxy "$run" "$run-proxy"
docker start "$run-proxy" >/dev/null
for _ in $(seq 1 30); do
  docker exec "$run-proxy" curl -sf -o /dev/null http://127.0.0.1:3128/healthz && break
  sleep 1
done

# The local-docker backend's container (createBody in
# packages/adapters/execution/local-docker/src/backend.ts).
proxy=http://egress-proxy:3128
tmpfs=rw,nosuid,nodev,noexec,size=268435456,uid=1000,gid=1000
docker run --rm --network "$run" --user 1000:1000 --read-only --cap-drop ALL \
  --security-opt no-new-privileges --memory 4608m --cpus 2 --pids-limit 512 \
  --tmpfs "/tmp:$tmpfs" --tmpfs "/home/bun:$tmpfs" --volume /workspace \
  -e "HTTP_PROXY=$proxy" -e "HTTPS_PROXY=$proxy" -e "http_proxy=$proxy" -e "https_proxy=$proxy" \
  -e NO_PROXY=localhost,127.0.0.1,::1,egress-proxy -e no_proxy=localhost,127.0.0.1,::1,egress-proxy -e NODE_USE_ENV_PROXY=1 \
  -v "$here/image-tools-session.ts:$scripts/session.ts:ro" \
  "$image" bun "$scripts/session.ts" || {
  docker logs "$run-proxy" 2>&1 | tail -40 >&2
  exit 1
}
