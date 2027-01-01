#!/usr/bin/env bash
# Installs the chart on a local kind cluster with its default values, over
# the development stand-ins in deps.yaml, and checks what a fresh install
# must reach: the migrate Job complete, the api answering /readyz and /docs,
# the egress proxy, the reconciler, the scheduler and slack Ready.
#
#   deploy/kind/up.sh        create (or reuse) the cluster and registry, build,
#                            push, install, check
#   deploy/kind/up.sh down   delete the cluster and the registry container
#                            (with CLUSTER_PROVIDER=orbstack, NAMESPACE and
#                            its default worker namespace alone)
#
# Images go through a registry container connected to the kind network (the
# kind + registry:2 pattern), so they have the digests the chart requires.
# The kubeconfig is written to $STATE_DIR, never to ~/.kube/config.
#
# KIND_MODEL (default none) also installs what a session needs; smoke.sh
# sets it and runs one:
#   none  an empty installation: no session runs
#   fake  tests/fixtures/settings/fake-model.json, its fake Messages API
#         (deps-fake-model.yaml), and the sample repository
#   real  tests/fixtures/settings/real-model.json and the sample repository,
#         with ANTHROPIC_API_KEY read by scripts/lib/real-model-key.sh
#         (the shell's, else the AGENT_PLATFORM_DOTENV file's line).
# Either way the settings' `"stored": true` keys are then set as the first
# owner through the console API, from fake-git's Pod
# (packages/testkit/src/seed-credentials-main.ts): the fake model's
# placeholder or the ANTHROPIC_API_KEY, and the fake GitHub App's key. They
# travel on stdin alone: never printed, never in an argument.
#
# CLUSTER_PROVIDER=orbstack uses OrbStack's built-in cluster (`orb start k8s`)
# instead of kind: it shares the Docker engine, so the images are built
# locally and referenced by their local digest, with no registry container.
# `down` then deletes only NAMESPACE and NAMESPACE-workers; the cluster stays
# as OrbStack keeps it.
# STATE_DIR defaults to ~/.cache/werft/orbstack/<namespace>.
# The images are tagged IMAGE_TAG (default kind-dev), apart from the tags
# the compose stacks give the same repositories.
#
# CLUSTER_PROVIDER=k3s uses the k3s already running on this machine
# (deploy/kata-check/install.sh), read from K3S_KUBECONFIG. The images go
# through the same registry container, which k3s's containerd reads at
# localhost over plain HTTP. `down` removes the registry container alone.
#
# EXTRA_VALUES names one more values file, laid over all the others (for example
# fewer replicas on a laptop).
#
# For load measurements (values-measure.yaml, values-measure-low.yaml):
#   KIND_WORKERS  worker nodes beside the control plane (0-20, default 0: one
#                 node that runs everything). With workers, kind keeps Pods off
#                 the control plane. A cluster of another size is refused:
#                 run `down` first.
#   KIND_SLOTS    config.limits.EXECUTION_SLOT_LIMIT, laid over every values file
#
# KIND_SHORT_GRACE=1 lays values-short-grace.yaml over the release.
#
# RELEASE_POD_SECURITY (restricted, baseline or privileged) labels NAMESPACE
# to enforce that Pod Security level on the chart's Pods. The label goes on
# once the stand-ins are up: they would not pass restricted, and a label
# turns no running Pod away.
#
# CHART_PACKAGE names a packaged chart (.github/scripts/chart-package.ts) to
# install instead of the checkout's, with the images its values name. With
# KIND_MODEL none nothing is built; otherwise the checkout's images are still
# built and pushed (fake-git runs the control host's, deploy/kind/upgrade.sh
# upgrades to them), but the release runs the package's.
#
# CI pulls nothing from Docker Hub:
#   KIND_NODE_IMAGE, REGISTRY_IMAGE  the node and registry images
#   KIND_REGISTRY_MIRROR             registry the nodes pull Docker Hub's names
#                                    from (.github/actions/registry-mirror)
#   BUN_IMAGE, BUILDKIT_SYNTAX       build args of the app images
# and reads main's image build cache (.github/actions/image-cache):
#   IMAGE_CACHE_ARCH                 arch of the images.yml cache scopes
#   APT_UPGRADE_KEY                  the day's key images.yml builds with
set -euo pipefail

CLUSTER_NAME="${CLUSTER_NAME:-werft-dev}"
REGISTRY_NAME="${REGISTRY_NAME:-${CLUSTER_NAME}-registry}"
REGISTRY_PORT="${REGISTRY_PORT:-5001}"
# Local end of the api port-forward the check below reads through.
FORWARD_PORT="${FORWARD_PORT:-13000}"
NAMESPACE="${NAMESPACE:-werft}"
RELEASE="${RELEASE:-werft}"
KIND_MODEL="${KIND_MODEL:-none}"
CLUSTER_PROVIDER="${CLUSTER_PROVIDER:-kind}"
REGISTRY_IMAGE="${REGISTRY_IMAGE:-registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373}"

case "$CLUSTER_PROVIDER" in
  kind | k3s | orbstack) ;;
  *) echo "CLUSTER_PROVIDER must be kind, k3s or orbstack, not '${CLUSTER_PROVIDER}'" >&2; exit 1 ;;
esac
# It names the one namespace `down` deletes, and a path below.
if ! [[ "$NAMESPACE" =~ ^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$ ]]; then
  echo "NAMESPACE must be a Kubernetes namespace name, not '${NAMESPACE}'" >&2
  exit 1
fi
# Per user, not a shared /tmp path another user could create first. The
# OrbStack cluster is shared, so there it is per namespace, and never the
# kind cluster's: its kubeconfig would point a later kind run at OrbStack.
if [ "$CLUSTER_PROVIDER" = orbstack ]; then
  STATE_DIR="${STATE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/werft/orbstack/${NAMESPACE}}"
else
  STATE_DIR="${STATE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/werft/kind/${CLUSTER_NAME}}"
fi

root="$(cd "$(dirname "$0")/../.." && pwd)"
export KUBECONFIG="${STATE_DIR}/kubeconfig"
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"

if [ "$CLUSTER_PROVIDER" = orbstack ]; then
  # OrbStack writes its context to the default kubeconfig.
  env -u KUBECONFIG kubectl config view --raw --minify --context orbstack >"$KUBECONFIG"
  chmod 600 "$KUBECONFIG"
  if [ "${1:-}" = down ]; then
    kubectl delete namespace "$NAMESPACE" --ignore-not-found --wait
    # The chart's default worker namespace, kept by helm on uninstall.
    workers="${NAMESPACE}-workers"
    workers="${workers:0:63}"
    kubectl delete namespace "${workers%-}" --ignore-not-found --wait
    exit 0
  fi
fi

if [ "$CLUSTER_PROVIDER" = k3s ] && [ "${1:-}" != down ]; then
  (umask 077 && cp "${K3S_KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}" "$KUBECONFIG")
fi

if [ "${1:-}" = down ]; then
  [ "$CLUSTER_PROVIDER" != kind ] ||
    kind delete cluster --name "$CLUSTER_NAME" --kubeconfig "$KUBECONFIG"
  docker rm -f "$REGISTRY_NAME" >/dev/null 2>&1 || true
  exit 0
fi

case "$KIND_MODEL" in
  none | fake | real) ;;
  *) echo "KIND_MODEL must be none, fake or real, not '${KIND_MODEL}'" >&2; exit 1 ;;
esac
KIND_WORKERS="${KIND_WORKERS:-0}"
if ! [[ "$KIND_WORKERS" =~ ^([0-9]|1[0-9]|20)$ ]]; then
  echo "KIND_WORKERS must be a whole number from 0 to 20, not '${KIND_WORKERS}'" >&2
  exit 1
fi
if [ "$CLUSTER_PROVIDER" != kind ] && [ "$KIND_WORKERS" != 0 ]; then
  echo "KIND_WORKERS needs CLUSTER_PROVIDER=kind: the nodes of another cluster are not up.sh's" >&2
  exit 1
fi
# The api's and the scheduler's parser takes the same range.
if [ -n "${KIND_SLOTS:-}" ] && ! [[ "$KIND_SLOTS" =~ ^(0|[1-9][0-9]{0,3}|10000)$ ]]; then
  echo "KIND_SLOTS must be a whole number from 0 to 10000, not '${KIND_SLOTS}'" >&2
  exit 1
fi
if [ "$CLUSTER_PROVIDER" != orbstack ]; then
if [ -z "$(docker ps -q --filter "name=^${REGISTRY_NAME}$")" ]; then
  docker run -d --restart=always -p "127.0.0.1:${REGISTRY_PORT}:5000" \
    --network bridge --name "$REGISTRY_NAME" "$REGISTRY_IMAGE" >/dev/null
fi
fi

image_repo="localhost:${REGISTRY_PORT}/werft"
[ "$CLUSTER_PROVIDER" != orbstack ] || image_repo="werft"
# Builds one app image and prints the digest the chart pins it by: the
# registry's after a push on kind and k3s; on OrbStack, whose cluster pulls from the
# Docker engine's own store, the manifest digest the containerd image store
# gives a local build.
publish() {
  local ref="${image_repo}-$1:dev"
  [ "$CLUSTER_PROVIDER" != orbstack ] || ref="${image_repo}-$1:${IMAGE_TAG:-kind-dev}"
  # The control host's fake-git runs testkit from this image, so a stack takes
  # its `local` target.
  local target=()
  [ "$1" != control-host ] || target=(--target local)
  # IMAGE_CACHE_ARCH (CI, after .github/actions/image-cache): read the layer
  # cache images.yml writes on main for this app and arch, never write it.
  docker build -q -f "$root/apps/$1/Dockerfile" -t "$ref" \
    ${target[@]+"${target[@]}"} \
    ${BUN_IMAGE:+--build-arg "BUN_IMAGE=$BUN_IMAGE"} \
    ${BUILDKIT_SYNTAX:+--build-arg "BUILDKIT_SYNTAX=$BUILDKIT_SYNTAX"} \
    ${APT_UPGRADE_KEY:+--build-arg "APT_UPGRADE_KEY=$APT_UPGRADE_KEY"} \
    ${IMAGE_CACHE_ARCH:+--cache-from "type=gha,scope=images-$1-${IMAGE_CACHE_ARCH}"} \
    "$root" >/dev/null || return
  if [ "$CLUSTER_PROVIDER" = orbstack ]; then
    local digest
    digest="$(docker images --digests --format '{{.Digest}}' "$ref")"
    # The classic image store has no digest for an image never pushed.
    if ! [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
      echo "no manifest digest for ${ref} ('${digest}'): the Docker engine must use the containerd image store" >&2
      return 1
    fi
    echo "$digest"
    return
  fi
  docker push -q "$ref" >/dev/null || return
  docker inspect --format '{{index .RepoDigests 0}}' "$ref" | sed 's/.*@//'
}
building=""
if [ -z "${CHART_PACKAGE:-}" ] || [ "$KIND_MODEL" != none ]; then
  # The three builds share nothing but their base images, so they run side by
  # side: one after another they took ~130s of a CI k8s-smoke run, most of it
  # each image's own apt and download layers. They run while the cluster starts,
  # too: they need the registry, not the cluster. Each writes its digest to a
  # file; a build that fails is named and stops the install.
  building=1
  built="$(mktemp -d)"
  pids=()
  apps=(control-host egress-proxy worker)
  for app in "${apps[@]}"; do
    publish "$app" >"$built/$app" &
    pids+=("$!")
  done
  # A cluster that fails to start leaves no build running behind it.
  trap wait EXIT
fi

if [ "$CLUSTER_PROVIDER" = kind ]; then
kind_config() {
  printf '%s\n' "kind: Cluster" "apiVersion: kind.x-k8s.io/v1alpha4"
  if [ "$KIND_WORKERS" != 0 ]; then
    printf '%s\n' "nodes:" "  - role: control-plane"
    for ((i = 0; i < KIND_WORKERS; i++)); do printf '%s\n' "  - role: worker"; done
  fi
  cat <<'EOF'
containerdConfigPatches:
  - |-
    [plugins."io.containerd.grpc.v1.cri".registry]
      config_path = "/etc/containerd/certs.d"
EOF
}
clusters="$(kind get clusters)"
if ! grep -qx "$CLUSTER_NAME" <<<"$clusters"; then
  kind_config | kind create cluster --name "$CLUSTER_NAME" --kubeconfig "$KUBECONFIG" \
    ${KIND_NODE_IMAGE:+--image "$KIND_NODE_IMAGE"} ${KIND_RETAIN:+--retain} --config -
fi
kind_nodes="$(kind get nodes --name "$CLUSTER_NAME")"
if [ "$(grep -c . <<<"$kind_nodes")" != $((KIND_WORKERS + 1)) ]; then
  echo "cluster ${CLUSTER_NAME} has nodes ${kind_nodes//$'\n'/ }, not ${KIND_WORKERS} workers and a control plane: run \`$0 down\` first" >&2
  exit 1
fi
# Pods pull localhost:<port>/... from the registry container by its name.
for node in $kind_nodes; do
  # This kind uses IPv4 only.
  docker exec "$node" sysctl -q -w net.ipv6.conf.default.disable_ipv6=1
  dir="/etc/containerd/certs.d/localhost:${REGISTRY_PORT}"
  docker exec "$node" mkdir -p "$dir"
  printf '[host."http://%s:5000"]\n' "$REGISTRY_NAME" | docker exec -i "$node" cp /dev/stdin "$dir/hosts.toml"
  # The node's containerd does not read the Docker daemon's registry-mirrors.
  if [ -n "${KIND_REGISTRY_MIRROR:-}" ]; then
    dir=/etc/containerd/certs.d/docker.io
    docker exec "$node" mkdir -p "$dir"
    printf 'server = "%s"\n[host."%s"]\n  capabilities = ["pull", "resolve"]\n' "$KIND_REGISTRY_MIRROR" "$KIND_REGISTRY_MIRROR" |
      docker exec -i "$node" cp /dev/stdin "$dir/hosts.toml"
  fi
done
fi

# Before the builds are waited for: these run no image of theirs, and pull their
# own meanwhile.
kubectl create namespace "$NAMESPACE" --dry-run=client -o yaml | kubectl apply -f -
# A second run may roll a stand-in, whose new Pod an earlier run's level
# would turn away; RELEASE_POD_SECURITY goes back on below.
if [ -n "${RELEASE_POD_SECURITY:-}" ]; then
  kubectl label namespace "$NAMESPACE" --overwrite pod-security.kubernetes.io/enforce=privileged
fi
kubectl -n "$NAMESPACE" create configmap localstack-init \
  --from-file=10-create-resources.sh="$root/infra/localstack/init/10-create-resources.sh" \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl -n "$NAMESPACE" apply -f "$root/deploy/kind/deps.yaml"

image_values=()
if [ -n "$building" ]; then
  failed=()
  for i in "${!apps[@]}"; do
    wait "${pids[$i]}" || failed+=("${apps[$i]}")
  done
  if [ "${#failed[@]}" -gt 0 ]; then
    rm -rf "$built"
    echo "image build failed: ${failed[*]}" >&2
    exit 1
  fi
  control_host_digest="$(<"$built/control-host")"
  egress_proxy_digest="$(<"$built/egress-proxy")"
  worker_digest="$(<"$built/worker")"
  rm -rf "$built"
  for digest in "$control_host_digest" "$egress_proxy_digest" "$worker_digest"; do
    [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || {
      echo "an image build printed no digest: '${digest}'" >&2
      exit 1
    }
  done
fi
# Only once the pushes above are done: Docker moves a container's published port
# to the network it joins, and refuses connections to it for a moment.
if [ "$CLUSTER_PROVIDER" = kind ]; then
  docker network connect kind "$REGISTRY_NAME" 2>/dev/null || true
fi
if [ -z "${CHART_PACKAGE:-}" ]; then
  image_values=(
    --set "images.controlHost.repository=${image_repo}-control-host"
    --set "images.controlHost.digest=${control_host_digest}"
    --set "images.egressProxy.repository=${image_repo}-egress-proxy"
    --set "images.egressProxy.digest=${egress_proxy_digest}"
    --set "images.worker.repository=${image_repo}-worker"
    --set "images.worker.digest=${worker_digest}"
  )
fi

deps=(postgres localstack)
values=(-f "$root/deploy/kind/values.yaml")
# A published chart from before secrets.catalogEnv was removed hands the api
# the Secret's keys listed there, ANTHROPIC_API_KEY by default, which this
# Secret no longer holds: it names one the Secret holds and no api reads.
if [ -n "${CHART_PACKAGE:-}" ] && chart_values="$(helm show values "$CHART_PACKAGE")" &&
  grep -q '^  catalogEnv:' <<<"$chart_values"; then
  values+=(--set-json 'secrets.catalogEnv=["E2E_OWNER_SECRET"]')
fi

if [ "$KIND_MODEL" != none ]; then
  sed "s#CONTROL_HOST_IMAGE#${image_repo}-control-host@${control_host_digest}#" "$root/deploy/kind/deps-session.yaml" |
    kubectl -n "$NAMESPACE" apply -f -
  deps+=(fake-git)
  values+=(-f "$root/deploy/kind/values-${KIND_MODEL}-model.yaml")
fi
[ -z "${KIND_SHORT_GRACE:-}" ] || values+=(-f "$root/deploy/kind/values-short-grace.yaml")
if [ "$KIND_MODEL" = fake ]; then
  testkit="$root/packages/testkit/src/fakes"
  kubectl -n "$NAMESPACE" create configmap fake-messages-source \
    --from-file="$testkit/anthropic-main.ts" \
    --from-file="$testkit/anthropic.ts" \
    --from-file="$testkit/bucket.ts" \
    --from-file="$testkit/latency.ts" \
    --from-file="$testkit/request-log.ts" \
    --from-file="$testkit/scripted-messages.ts" \
    --dry-run=client -o yaml | kubectl apply -f -
  kubectl -n "$NAMESPACE" apply -f "$root/deploy/kind/deps-fake-model.yaml"
  deps+=(fake-messages)
fi

# The Secret the chart reads. The authorizer token is random per cluster,
# never printed and never on a command line, and so are the master key and
# the seed of the first owner's password; the rest are the stand-ins' local
# defaults.
if [ "$KIND_MODEL" = real ]; then
  set +x
  # shellcheck source=../../scripts/lib/real-model-key.sh
  . "$root/scripts/lib/real-model-key.sh"
  if ! real_model_key_from_dotenv; then
    echo "KIND_MODEL=real: no ANTHROPIC_API_KEY in the shell or in ${AGENT_PLATFORM_DOTENV:-.env}" >&2
    exit 1
  fi
fi
if ! kubectl -n "$NAMESPACE" get secret werft >/dev/null 2>&1; then
  kubectl -n "$NAMESPACE" create secret generic werft \
    --from-literal=DATABASE_URL=postgresql://postgres:dev@postgres:5432/sessions \
    --from-file=EGRESS_AUTHORIZER_TOKEN=<(openssl rand -hex 32 | tr -d '\n') \
    --from-file=PLATFORM_SECRET_KEY=<(openssl rand -hex 32 | tr -d '\n') \
    --from-file=E2E_OWNER_SECRET=<(openssl rand -hex 32 | tr -d '\n') \
    --from-literal=AWS_ACCESS_KEY_ID=test \
    --from-literal=AWS_SECRET_ACCESS_KEY=test >/dev/null
elif [ "$(kubectl -n "$NAMESPACE" get secret werft -o 'go-template={{if .data.PLATFORM_SECRET_KEY}}set{{end}}')" != set ]; then
  key_patch="$(mktemp)"
  printf '{"data":{"PLATFORM_SECRET_KEY":"%s"}}' "$(openssl rand -hex 32 | tr -d '\n' | base64 | tr -d '\n')" >"$key_patch"
  kubectl -n "$NAMESPACE" patch secret werft --patch-file "$key_patch" >/dev/null
  rm -f "${key_patch:?}"
fi
# The seed of the first owner's password: the checks release their agent as
# that owner (release-key.sh). A Secret from before it gets one: the old
# BOOTSTRAP_TOKEN's value when it held one, so an owner made with it logs in.
if [ "$(kubectl -n "$NAMESPACE" get secret werft -o 'go-template={{if .data.E2E_OWNER_SECRET}}set{{end}}')" != set ]; then
  seed_patch="$(mktemp)"
  seed="$(kubectl -n "$NAMESPACE" get secret werft -o 'go-template={{with .data.BOOTSTRAP_TOKEN}}{{.}}{{end}}')"
  [ -n "$seed" ] || seed="$(openssl rand -hex 32 | tr -d '\n' | base64 | tr -d '\n')"
  printf '{"data":{"E2E_OWNER_SECRET":"%s"}}' "$seed" >"$seed_patch"
  unset seed
  kubectl -n "$NAMESPACE" patch secret werft --patch-file "$seed_patch" >/dev/null
  rm -f "${seed_patch:?}"
fi
# A released chart (upgrade.sh's starting point) may still require the
# conversation runtime's bearer. The checkout's chart needs none: the runtime
# enrols for its own.
if [ -n "${CHART_PACKAGE:-}" ] && [ "$(kubectl -n "$NAMESPACE" get secret werft -o 'go-template={{if .data.CONVERSATION_RUNTIME_TOKEN}}set{{end}}')" != set ]; then
  bearer_patch="$(mktemp)"
  printf '{"data":{"CONVERSATION_RUNTIME_TOKEN":"%s"}}' "$(openssl rand -hex 32 | tr -d '\n' | base64 | tr -d '\n')" >"$bearer_patch"
  kubectl -n "$NAMESPACE" patch secret werft --patch-file "$bearer_patch" >/dev/null
  rm -f "${bearer_patch:?}"
fi
# The apps' URL, as role werft_app; migrate, as the superuser above, makes
# the role with this password. A Secret from before it gets one.
if [ "$(kubectl -n "$NAMESPACE" get secret werft -o 'go-template={{if .data.APP_DATABASE_URL}}set{{end}}')" != set ]; then
  app_patch="$(mktemp)"
  printf '{"data":{"APP_DATABASE_URL":"%s"}}' "$(printf 'postgresql://werft_app:%s@postgres:5432/sessions' "$(openssl rand -hex 16)" | base64 | tr -d '\n')" >"$app_patch"
  kubectl -n "$NAMESPACE" patch secret werft --patch-file "$app_patch" >/dev/null
  rm -f "${app_patch:?}"
fi
# Kept unexported for the seed below, so no command before it inherits it.
kind_model_key="${ANTHROPIC_API_KEY:-}"
unset ANTHROPIC_API_KEY

for dep in "${deps[@]}"; do
  kubectl -n "$NAMESPACE" rollout status "deploy/$dep" --timeout=300s
done
case "${RELEASE_POD_SECURITY:-}" in
  "") ;;
  restricted | baseline | privileged)
    kubectl label namespace "$NAMESPACE" --overwrite \
      "pod-security.kubernetes.io/enforce=${RELEASE_POD_SECURITY}"
    ;;
  *) echo "RELEASE_POD_SECURITY must be restricted, baseline or privileged, not '${RELEASE_POD_SECURITY}'" >&2; exit 1 ;;
esac

# The chart directory and its name come from the checkout, which may differ
# from this script's expectations (another default Secret, another path).
chart="$(dirname "$(printf '%s\n' "$root"/deploy/helm/*/Chart.yaml | sed -n 1p)")"
chart_name="$(sed -n 's/^name: //p' "$chart/Chart.yaml")"

# Helm waits for the migrate hook, and the rollouts below for the rest.
helm upgrade --install "$RELEASE" "${CHART_PACKAGE:-$chart}" \
  --namespace "$NAMESPACE" \
  "${values[@]}" \
  ${EXTRA_VALUES:+-f "$EXTRA_VALUES"} \
  ${KIND_SLOTS:+--set "config.limits.EXECUTION_SLOT_LIMIT=$KIND_SLOTS"} \
  --set "secrets.name=werft" \
  ${image_values[@]+"${image_values[@]}"} \
  --timeout 10m

fullname="$RELEASE"
case "$RELEASE" in *"$chart_name"*) ;; *) fullname="${RELEASE}-${chart_name}" ;; esac
fullname="${fullname:0:50}"
fullname="${fullname%-}"

kubectl -n "$NAMESPACE" wait --for=condition=complete "job/${fullname}-migrate" --timeout=60s
for deploy in api egress-proxy reconciler scheduler slack; do
  kubectl -n "$NAMESPACE" rollout status "deploy/${fullname}-${deploy}" --timeout=600s
done

if [ "$KIND_MODEL" != none ]; then
  NAMESPACE="$NAMESPACE" RELEASE="$RELEASE" "$root/scripts/k8s-api.sh" \
    settings seed --document - <"$root/tests/fixtures/settings/${KIND_MODEL}-model.json"
  kubectl -n "$NAMESPACE" rollout restart "deploy/${fullname}-api"
  kubectl -n "$NAMESPACE" rollout status "deploy/${fullname}-api" --timeout=600s
fi

kubectl -n "$NAMESPACE" port-forward "svc/${fullname}-api" "${FORWARD_PORT}:3000" >"$STATE_DIR/port-forward.log" 2>&1 &
forward=$!
trap 'kill "$forward" 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do
  curl -s -o /dev/null "http://127.0.0.1:${FORWARD_PORT}/healthz" && break
  sleep 1
done
status=0
for path in /readyz /docs; do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${FORWARD_PORT}${path}")"
  echo "GET ${path} -> ${code}"
  [ "$code" = 200 ] || status=1
done

if [ "$KIND_MODEL" != none ] && [ "$status" = 0 ]; then
  # shellcheck source=../../scripts/lib/seed-credentials.sh
  . "$root/scripts/lib/seed-credentials.sh"
  # shellcheck source=release-key.sh
  . "$root/deploy/kind/release-key.sh"
  kind_owner_cookie() {
    E2E_API_URL="http://127.0.0.1:${FORWARD_PORT}" \
      E2E_OWNER_SECRET="$(kubectl -n "$NAMESPACE" get secret werft -o 'go-template={{index .data "E2E_OWNER_SECRET" | base64decode}}')" \
      E2E_SETUP_TOKEN="$(kind_setup_link_token "$fullname")" \
      bun run "$root/tests/e2e/owner-cookie.ts"
  }
  # kubectl exec passes no environment: the cookie goes first on stdin.
  kind_seed() {
    { printf '%s\n' "$SEED_COOKIE"; cat; } |
      kubectl -n "$NAMESPACE" exec -i deploy/fake-git -- sh -c \
        "read -r SEED_COOKIE && export SEED_COOKIE SEED_API_URL=http://${fullname}-api:3000 && exec bun run packages/testkit/src/seed-credentials-main.ts"
  }
  if [ "$KIND_MODEL" = fake ]; then
    # The fake model takes any key.
    kind_placeholder_key=local-placeholder-key
    seeds=(connections:fake-messages=kind_placeholder_key connections:fake-decisions=kind_placeholder_key)
  else
    seeds=(connections:anthropic=kind_model_key)
  fi
  seed_credentials kind_owner_cookie "${seeds[@]}" repositories:sample-app -- kind_seed ||
    { echo "storing the settings' keys failed" >&2; status=1; }
  # The execution settings, as the owner: an unowned workspace, and a
  # stopped session's, is reclaimed on the next pass, as smoke.sh's reclaim
  # step needs within 180 s, where the product waits an hour and a day. On
  # the real model a session spends a dollar at most.
  settings='"workspace_gc_min_age_sec":0,"workspace_stopped_ttl_sec":0'
  [ "$KIND_MODEL" != real ] ||
    settings+=',"session_cost_limit_usd":1'
  if [ "$status" = 0 ]; then
    # shellcheck source=../../scripts/lib/scheduler-pass.sh
    . "$root/scripts/lib/scheduler-pass.sh"
    { kind_owner_cookie | bun run "$root/scripts/lib/execution-settings.ts" \
      "http://127.0.0.1:${FORWARD_PORT}" "{${settings}}" &&
      wait_scheduler_pass kubectl -n "$NAMESPACE" exec "deploy/${fullname}-scheduler" --; } ||
      { echo "saving the execution settings failed" >&2; status=1; }
  fi
  # The keys went through one replica; the others read them on their next
  # catalog refresh. A restart has every replica read them now.
  if [ "$status" = 0 ]; then
    kubectl -n "$NAMESPACE" rollout restart "deploy/${fullname}-api"
    kubectl -n "$NAMESPACE" rollout status "deploy/${fullname}-api" --timeout=600s
  fi
fi
unset kind_model_key

kubectl -n "$NAMESPACE" get jobs,deploy,pods -o wide
exit "$status"
