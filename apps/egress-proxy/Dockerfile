# syntax=docker/dockerfile:1.7
# Egress proxy image: the only route off every worker network, so
# it ships as a released, digest-pinned image like the other apps instead of
# a source tree mounted into a stock Bun image. Built from the
# repository root (`docker build -f apps/egress-proxy/Dockerfile .`).
#
# Base pinned by the multi-arch index digest of oven/bun:1.4.5; see
# apps/worker/Dockerfile for why and tests/images.test.ts for the check.
ARG BUN_IMAGE=oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18

# Installed for the one package of npm the proxy ships, the secret filter,
# which `runtime` copies out. The proxy imports nothing else but Bun, its own
# files and the files of @werft-ai/system and @werft-ai/contracts copied below:
# tests/images.test.ts fails when those lists and the proxy's imports differ.
FROM ${BUN_IMAGE} AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
RUN --mount=type=bind,source=apps,target=/src/apps \
    --mount=type=bind,source=packages,target=/src/packages \
  cd /src && find apps packages -name package.json -exec cp --parents '{}' /app/ \;
RUN --mount=type=bind,source=scripts/bun-install.sh,target=/tmp/bun-install.sh \
    --mount=type=bind,source=scripts/image-prune.sh,target=/tmp/image-prune.sh \
  sh /tmp/bun-install.sh --frozen-lockfile --production --filter ./apps/egress-proxy \
  && sh /tmp/image-prune.sh --delete /app egress-proxy

FROM ${BUN_IMAGE} AS runtime
# Debian's security fixes: see APT_UPGRADE_KEY in apps/worker/Dockerfile.
ARG APT_UPGRADE_KEY=
RUN apt-get update --error-on=any \
  && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --with-new-pkgs \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# Owned by root and only readable by the proxy's user, so a compromised
# proxy cannot rewrite the code the next start runs.
COPY apps/egress-proxy/package.json ./
# Werft's license, and the licenses of what this image ships: the Bun base and
# the secret filter, whose own are beside it.
# The lists of package advisories, of tool versions and of fetched files too,
# when the build was given them (images.yml's publish jobs always are): without one the proxy
# starts on an empty list.
COPY LICENSE LICENSE-FREEE.md package-advisories-v1.g[z] tool-versions-v1.g[z] fetched-files-v1.g[z] THIRD_PARTY_NOTICES.md ./
COPY --from=deps /app/node_modules/@94soon/secret-filter ./node_modules/@94soon/secret-filter
COPY apps/egress-proxy/src ./src
COPY packages/contracts/package.json ./node_modules/@werft-ai/contracts/
COPY packages/contracts/src/agents/builtin-mcp.ts ./node_modules/@werft-ai/contracts/src/agents/
COPY packages/contracts/src/shared/agent-error-rows.ts packages/contracts/src/shared/agent-error.ts packages/contracts/src/shared/agent-screens.ts packages/contracts/src/shared/agent-tool-rows.ts packages/contracts/src/shared/console-menu.ts packages/contracts/src/shared/error-definitions.ts ./node_modules/@werft-ai/contracts/src/shared/
COPY packages/system/package.json ./node_modules/@werft-ai/system/
COPY packages/system/src/approval-input-hash.ts packages/system/src/canonical-json.ts packages/system/src/entry-rules.ts packages/system/src/fetched-files.ts packages/system/src/ip-address.ts packages/system/src/log-forward.ts packages/system/src/log-record.ts packages/system/src/mcp-confirm.ts packages/system/src/package-advisories.ts packages/system/src/redaction.ts packages/system/src/secret-filter.ts packages/system/src/secret-rules.ts packages/system/src/tools.ts packages/system/src/trace-id.ts packages/system/src/upstream-http.ts packages/system/src/values-after-names.ts packages/system/src/web-addresses.ts packages/system/src/wire-values.ts ./node_modules/@werft-ai/system/src/
# The corresponding source of every Debian package in this image;
# see apps/worker/Dockerfile.
RUN --mount=type=bind,source=scripts/third-party-notices.ts,target=/tmp/third-party-notices.ts \
  bun /tmp/third-party-notices.ts --debian-sources >DEBIAN_SOURCES.md
USER 1000:1000
ENV NODE_ENV=production
# The Werft version this image is (images.yml: a release tag or a commit) as
# its version label, not the bun base image's, and as the `version` of every
# log line. After every RUN, so a new commit misses no cached layer.
ARG WERFT_VERSION=
ENV WERFT_VERSION=${WERFT_VERSION}
LABEL org.opencontainers.image.version=${WERFT_VERSION:-0.0.0-unknown}
EXPOSE 3128
CMD ["bun", "run", "src/main.ts"]

# The last stage is the default target, and the one images.yml builds
# (`target: release`). The proxy ships only src/ minus .dockerignore's tests.
FROM runtime AS release
