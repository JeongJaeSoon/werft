# syntax=docker/dockerfile:1.7
# Control-host image: one executable, five roles —
# `apps/control-host/src/main.ts api|metrics|scheduler|reconciler|slack` — none
# of them with the Agent SDK or the Claude Code executable.
# Only the scheduler role is given the Docker socket, and it runs as root
# for that (compose `user:`); the image default stays uid 1000. Built from
# the repository root (`docker build -f apps/control-host/Dockerfile .`).
#
# Base pinned by the multi-arch index digest of oven/bun:1.4.5; see
# apps/worker/Dockerfile for why and tests/images.test.ts for the check.
ARG BUN_IMAGE=oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18

FROM ${BUN_IMAGE} AS manifests
WORKDIR /app
COPY package.json bun.lock bunfig.toml tsconfig.base.json THIRD_PARTY_NOTICES.md ./
# Keep the workspace layout, but let source-only edits reuse the install layers.
RUN --mount=type=bind,source=apps,target=/src/apps \
    --mount=type=bind,source=packages,target=/src/packages \
  cd /src && find apps packages -name package.json -exec cp --parents '{}' /app/ \;

FROM ${BUN_IMAGE} AS deps
WORKDIR /app
COPY --from=manifests /app/ ./
# --filter limits the install to the one app this image runs, which is what
# keeps @anthropic-ai/* out of it; the lockfile stays frozen either way.
RUN --mount=type=bind,source=scripts/bun-install.sh,target=/tmp/bun-install.sh \
  sh /tmp/bun-install.sh --frozen-lockfile --production \
    --filter ./apps/control-host \
  && test ! -e node_modules/@anthropic-ai
COPY apps ./apps
COPY packages ./packages
COPY docs/api/index.html docs/api/scalar.js ./docs/api/
# The API sends these to Slack: the icons of the workspace's own app and of the
# assistant's.
COPY assets/branding/werft-face-512.png assets/branding/assistant-512.png ./assets/branding/

# What the console checks answers with, made from the API's definitions.
FROM deps AS api-schemas
RUN bun apps/control-host/scripts/generate-openapi.ts

FROM ${BUN_IMAGE} AS web
WORKDIR /app
COPY --from=manifests /app/ ./
RUN --mount=type=bind,source=scripts/bun-install.sh,target=/tmp/bun-install.sh \
  sh /tmp/bun-install.sh --frozen-lockfile --filter ./apps/web
COPY apps/web ./apps/web
COPY packages ./packages
COPY --from=api-schemas /app/packages/core/src/schemas/responses.gen.ts ./packages/core/src/schemas/
COPY assets/branding/favicon ./assets/branding/favicon
RUN bun run --cwd apps/web build \
  && test -f apps/web/dist/index.html \
  && test -f apps/web/dist/werft-face-32.png \
  && ls apps/web/dist/assets/*.js.gz apps/web/dist/assets/*.css.gz

# What is published: deps without test sources, testkit, the demo tools, the
# other apps' source and packages nothing loads (scripts/image-prune.sh).
# `deps` itself stays whole for the `local` target.
FROM deps AS pruned
RUN --mount=type=bind,source=scripts/image-prune.sh,target=/tmp/image-prune.sh \
  sh /tmp/image-prune.sh --delete /app control-host

FROM ${BUN_IMAGE} AS runtime
# git: the checkpoint verifier fetches each workspace bundle into a scratch
# repository; without the executable every checkpoint finalize fails with ENOENT
# and no pointer ever advances. The smoke test checks it.
# ca-certificates: a session's push runs git over https from this container
# (packages/adapters/forge/github/src/git-push.ts). --no-install-recommends
# drops it from git, and without it every https push fails at ls-remote.
# tini: see ENTRYPOINT.
# The upgrade: see APT_UPGRADE_KEY in apps/worker/Dockerfile.
ARG APT_UPGRADE_KEY=
RUN apt-get update --error-on=any \
  && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --with-new-pkgs \
  && apt-get install -y --no-install-recommends ca-certificates git tini \
  && rm -rf /var/lib/apt/lists/*
# The base image ships a non-root `bun` user as 1000:1000; the API runs as it.
RUN test "$(id -u bun)" = 1000
WORKDIR /app
# Compose's volume for the audit export's key takes this owner while it is
# empty, so migrate, which runs as the app's user, can write the key there.
RUN install -d -o 1000 -g 1000 -m 0700 /run/werft/audit-export
# Root's: the app's own user runs this tree and cannot change it. The smoke
# test lists every path that user can write.
COPY --from=pruned /app /app
COPY --from=web /app/apps/web/dist /app/apps/web/dist
# The lists of package advisories and of tool versions too, when the build was
# given them: see apps/egress-proxy/Dockerfile.
COPY LICENSE LICENSE-FREEE.md package-advisories-v1.g[z] tool-versions-v1.g[z] fetched-files-v1.g[z] ./
# The corresponding source of every Debian package in this image;
# see apps/worker/Dockerfile.
RUN --mount=type=bind,source=scripts/third-party-notices.ts,target=/tmp/third-party-notices.ts \
  bun /tmp/third-party-notices.ts --debian-sources >DEBIAN_SOURCES.md
USER 1000:1000
ENV NODE_ENV=production
ENV WEB_DIST_DIR=/app/apps/web/dist
# The Werft version this image is (a release tag or a commit), which the
# built-in `werft` MCP server answers as and pins its docs links to. images.yml
# and scripts/local.sh pass it; empty is 0.0.0-unknown. The docs it
# answers from are apps/docs/content, copied with apps above; the smoke test
# checks they are there.
ARG WERFT_VERSION=
ENV WERFT_VERSION=${WERFT_VERSION}
# The image's version label: the bun base image's own would say bun's.
# After every RUN, so a new commit misses no cached layer.
LABEL org.opencontainers.image.version=${WERFT_VERSION:-0.0.0-unknown}
EXPOSE 3000
# An init as PID 1 wherever the image runs, not only under compose's
# `init: true`: the checkpoint verifier kills a git that outlives its timeout
# by process group, and the helpers that orphans are reparented to PID 1. bun
# never waits for children it did not spawn, so under bun each would stay a
# zombie for the container's life. `-s` makes tini the subreaper too when
# something else (`docker run --init`) already holds PID 1. It also forwards
# SIGTERM, which bun as PID 1 ignored until the stop timeout killed it. The
# base image's entrypoint stays in the chain so `docker run <image> <file>`
# still means `bun <file>`.
ENTRYPOINT ["/usr/bin/tini", "-s", "--", "/usr/local/bin/docker-entrypoint.sh"]
# Other roles: `bun run apps/control-host/src/main.ts metrics` serves the
# metrics endpoint; `<scheduler|reconciler|slack>` runs that role's pass loop
# (compose's services); add `--once` for one pass.
CMD ["bun", "run", "apps/control-host/src/main.ts", "api"]

# The fake-model stack's MCP server (infra/compose.local.yml `fake-mcp`):
# testkit with the packages it imports installed here, so the server starts
# without fetching any. A fresh clone has no node_modules for a checkout
# mount to resolve them from, and bun's fetch at start could outlast the
# healthcheck. Nothing publishes it.
FROM ${BUN_IMAGE} AS fake-mcp
WORKDIR /app
COPY --from=manifests /app/ ./
RUN --mount=type=bind,source=scripts/bun-install.sh,target=/tmp/bun-install.sh \
  sh /tmp/bun-install.sh --frozen-lockfile --production --filter ./packages/testkit
COPY packages/testkit ./packages/testkit
USER 1000:1000
CMD ["bun", "run", "packages/testkit/src/fake-mcp-main.ts"]

# The local stack's image (scripts/local.sh, the e2e and kind stacks): the
# published image plus what they run from it: testkit's fake git host and
# mock IdPs, and the demo-account CLIs, which DEMO_ACCOUNTS=local gates. Never
# published; demo-data.ts imports demo-accounts.ts, so they travel together.
FROM runtime AS local
COPY --from=deps /app/packages/testkit /app/packages/testkit
COPY --from=deps /app/apps/control-host/src/cli/demo-accounts.ts /app/apps/control-host/src/cli/demo-data.ts /app/apps/control-host/src/cli/
# The fake GitHub App's key directory: a compose volume mounted here takes
# this owner, so the fake (uid 1000) can write the key it generates.
USER root
RUN install -d -o 1000 -g 1000 -m 0700 /var/lib/fake-github
USER 1000:1000

# The last stage is the default target, and the one images.yml builds
# (`target: release`): a stage added above never becomes the published image.
FROM runtime AS release
