# syntax=docker/dockerfile:1.7
# Worker image: Bun runtime + the worker's production closure + the engine
# executables its installed runtimes bundle (@werft-ai/runtime-registry). Built
# from the repository root (`docker build -f apps/worker/Dockerfile .`).
#
# Base pinned by the multi-arch index digest of oven/bun:1.4.5 so amd64 CI
# and arm64 laptops build from one file. tests/images.test.ts keeps the three
# app Dockerfiles on the same digest; bump them together.
#
# The pin fixes Bun, not Debian: oven/bun does not rebuild a released tag, so
# the base's packages age with it. Every shipped stage therefore
# runs `apt-get upgrade`, keyed by APT_UPGRADE_KEY: images.yml passes the UTC
# date, so its layer cache takes each day's security fixes once; a local
# build keeps its cached layer. Two builds of one commit on different days
# can differ in Debian package versions; a release pins what it shipped by
# image digest. `--error-on=any`: a source that failed to fetch would
# otherwise leave its fixes out of a build that still passes. A fix that
# would remove a package stays held back (no full-upgrade in an image) and
# surfaces in images.yml's scan instead.
ARG BUN_IMAGE=oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18

FROM ${BUN_IMAGE} AS deps
WORKDIR /app
# THIRD_PARTY_NOTICES.md: the licenses of what this image ships.
COPY package.json bun.lock bunfig.toml tsconfig.base.json THIRD_PARTY_NOTICES.md ./
COPY apps ./apps
COPY packages ./packages
# --filter limits the install to apps/worker and the workspaces it depends on,
# which keeps the database driver, ORM and the web console's packages out. The lockfile
# carries every SDK platform package; --production keeps the linux ones that
# match this build's arch and drops testkit and the other devDependencies. The
# installed runtimes' image:verify checks each engine executable and drops the
# platform builds the engine will not run (for Claude, the ~200 MB musl twin),
# before this layer is copied into the runtime stage.
#
# WORKER_RUNTIME picks the one engine this image holds (the platform runs one
# engine per worker image). Empty is the registry as checked in; a runtime
# kind copies registry/variants/<kind>.* over package.json and src/index.ts
# first, so the import, the installed closure and image:verify change together.
# An unknown kind fails the build instead of shipping the default engine.
ARG WORKER_RUNTIME=
RUN --mount=type=bind,source=scripts/bun-install.sh,target=/tmp/bun-install.sh \
  reg=packages/adapters/runtimes/registry \
  && if [ -n "$WORKER_RUNTIME" ]; then \
       test -f "$reg/variants/$WORKER_RUNTIME.ts" \
         && test -f "$reg/variants/$WORKER_RUNTIME.package.json" \
         || { echo "unknown WORKER_RUNTIME: $WORKER_RUNTIME" >&2; exit 1; }; \
       cp "$reg/variants/$WORKER_RUNTIME.ts" "$reg/src/index.ts"; \
       cp "$reg/variants/$WORKER_RUNTIME.package.json" "$reg/package.json"; \
     fi \
  && sh /tmp/bun-install.sh --frozen-lockfile --production \
    --filter ./apps/worker \
  && bun run --filter @werft-ai/runtime-registry image:verify

# What is published: deps without test sources, testkit, the demo tools and
# the other apps (scripts/image-prune.sh).
FROM deps AS pruned
RUN --mount=type=bind,source=scripts/image-prune.sh,target=/tmp/image-prune.sh \
  sh /tmp/image-prune.sh --delete /app worker

# The Python packages skill scripts import: wheels from PyPI, each pinned by
# sha256 in python-requirements.txt, none from Debian, whose builds of them
# carry many vulnerabilities with no fixed version. The download stays in this
# stage; the pip a session runs is Debian's, in the runtime stage. The reportlab
# wheel's Monotype and Adobe Type 1 fonts are all rights reserved, so they are
# removed (Debian's build leaves them out too); PDF's standard fonts need no
# font file.
FROM ${BUN_IMAGE} AS python-packages
COPY apps/worker/python-requirements.txt /tmp/python-requirements.txt
RUN apt-get update --error-on=any \
  && apt-get install -y --no-install-recommends python3-pip \
  && python3 -m pip install --no-cache-dir --no-deps --require-hashes \
    --only-binary=:all: --break-system-packages --target /opt/python \
    -r /tmp/python-requirements.txt \
  && PYTHONPATH=/opt/python python3 -m pip check \
  && rm -rf /opt/python/bin \
  && cd /opt/python/reportlab/fonts \
  && rm _*.pfb _*.afm co*_*.pfb co*_*.afm sy_*.pfb sy_*.afm z?_*.pfb z?_*.afm

FROM ${BUN_IMAGE} AS engine-guard
RUN apt-get update --error-on=any \
  && apt-get install -y --no-install-recommends gcc libc6-dev
COPY apps/worker/engine-guard.c /tmp/engine-guard.c
RUN gcc -Wall -Wextra -Werror -shared -fPIC -o /engine-guard.so /tmp/engine-guard.c

# Korean and Japanese for the PDFs and images a session makes: one font with
# every letter and symbol of both, as TrueType outlines, the only kind
# reportlab embeds (Noto CJK's static files have CFF ones). Bumped by hand with
# SARASA_VERSION in scripts/third-party-notices.ts; tests/images.test.ts keeps
# them equal.
FROM --platform=$BUILDPLATFORM ${BUN_IMAGE} AS fonts
ARG SARASA_VERSION=1.0.44
RUN apt-get update --error-on=any \
  && apt-get install -y --no-install-recommends 7zip
RUN --mount=type=bind,source=scripts/fetch-pinned.ts,target=/tmp/fetch-pinned.ts \
  FETCH_PINNED_MAX_BYTES=67108864 FETCH_PINNED_TIMEOUT_MS=300000 \
  bun /tmp/fetch-pinned.ts \
  https://github.com/be5invis/Sarasa-Gothic/releases/download/v${SARASA_VERSION}/SarasaUiJ-TTF-Unhinted-${SARASA_VERSION}.7z \
  90731d67e02211b0a6cedacb3e2882da152199ca8b4aeb7163f5a5bc2981c880 \
  /tmp/sarasa.7z \
  https://api.github.com/repos/be5invis/Sarasa-Gothic/releases/assets/797134873 \
  && 7z x -o/tmp/sarasa /tmp/sarasa.7z SarasaUiJ-Regular.ttf SarasaUiJ-Bold.ttf
# The archive holds no license file.
RUN --mount=type=bind,source=scripts/fetch-pinned.ts,target=/tmp/fetch-pinned.ts \
  bun /tmp/fetch-pinned.ts \
  https://raw.githubusercontent.com/be5invis/Sarasa-Gothic/v${SARASA_VERSION}/LICENSE \
  32c932e0dbae4f6e6386964bbc2d04178707665a05ca65cf636241af13d50a53 \
  /tmp/sarasa/LICENSE \
  https://cdn.jsdelivr.net/gh/be5invis/Sarasa-Gothic@v${SARASA_VERSION}/LICENSE \
  && chmod 0644 /tmp/sarasa/*

# Git LFS, for a session's LFS objects through the proxy's repository route.
# Built here from upstream's release source rather than taken as its binary or
# Debian's package: both link a golang.org/x/net the image scan fails on,
# and the scan takes no exception for it. The same holds for
# github.com/klauspost/compress 1.19.1 (GO-2026-6865, fixed in 1.20.2). The
# build moves x/net to GIT_LFS_X_NET and compress to GIT_LFS_COMPRESS;
# go.mod and go.sum must then hash to the pins below, which
# fixes every module the binary links. Source, Go toolchain and module set are
# pinned; bumped by hand, since the daily apt upgrade does not reach them.
# The toolchain stays in this stage. THIRD_PARTY_NOTICES names the versions
# (GIT_LFS_* in scripts/third-party-notices.ts; tests/images.test.ts keeps
# them equal). On the build platform: Go cross-compiles, no emulation.
FROM --platform=$BUILDPLATFORM ${BUN_IMAGE} AS git-lfs
ARG GIT_LFS_VERSION=3.8.1
# The commit v3.8.1 tags; `git lfs version` reports it.
ARG GIT_LFS_COMMIT=a662a6dbfedf706cfa9fc7a5b7bcc7ba2e2c8a65
ARG GIT_LFS_X_NET=0.64.0
ARG GIT_LFS_COMPRESS=1.20.2
ARG GIT_LFS_GO=1.27.5
ARG BUILDARCH
ARG TARGETARCH
RUN --mount=type=bind,source=scripts/fetch-pinned.ts,target=/tmp/fetch-pinned.ts \
  bun /tmp/fetch-pinned.ts \
  https://github.com/git-lfs/git-lfs/releases/download/v${GIT_LFS_VERSION}/git-lfs-v${GIT_LFS_VERSION}.tar.gz \
  1939307bef808580f7c8954ede7072889d7e76721f5d6fdc4ab110bf907330ab \
  /tmp/git-lfs-src.tar.gz \
  https://api.github.com/repos/git-lfs/git-lfs/releases/assets/666389036
ADD --checksum=sha256:174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91 \
  https://dl.google.com/go/go${GIT_LFS_GO}.linux-amd64.tar.gz \
  /tmp/go-amd64.tar.gz
ADD --checksum=sha256:6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb \
  https://dl.google.com/go/go${GIT_LFS_GO}.linux-arm64.tar.gz \
  /tmp/go-arm64.tar.gz
# The base has no CA roots; Go needs them to reach the module proxy. Trixie's
# package, pinned to its archive sha256 and unpacked only (no maintainer
# scripts): Go reads every certificate under SSL_CERT_DIR. Not an ADD: that
# has no retry, and snapshot.debian.org has answered with a body of another
# hash for this pin. Bun carries its own roots; fetch-pinned.ts
# retries a wrong body like a failed request and writes only the pinned bytes.
RUN --mount=type=bind,source=scripts/fetch-pinned.ts,target=/tmp/fetch-pinned.ts \
  bun /tmp/fetch-pinned.ts \
  https://snapshot.debian.org/archive/debian/20250419T084132Z/pool/main/c/ca-certificates/ca-certificates_20250419_all.deb \
  ef590f89563aa4b46c8260d49d1cea0fc1b181d19e8df3782694706adf05c184 \
  /tmp/ca-certificates.deb \
  && dpkg-deb -x /tmp/ca-certificates.deb /tmp/ca-certificates
ENV SSL_CERT_DIR=/tmp/ca-certificates/usr/share/ca-certificates/mozilla
WORKDIR /tmp/git-lfs-src
# GOTOOLCHAIN=local: the go directive x/net raises must not fetch another Go.
# Modules come through proxy.golang.org, checked against sum.golang.org.
RUN tar -xzf "/tmp/go-${BUILDARCH}.tar.gz" -C /usr/local \
  && tar -xzf /tmp/git-lfs-src.tar.gz --strip-components=1 \
  && export PATH="/usr/local/go/bin:${PATH}" GOTOOLCHAIN=local \
  && go get "golang.org/x/net@v${GIT_LFS_X_NET}" "github.com/klauspost/compress@v${GIT_LFS_COMPRESS}" \
  && echo "bff3639b67b505b375674137efd4e2b06e22d527e13dbfb32ee4fb93c4b0ec08  go.mod" | sha256sum -c - \
  && echo "184d78b77a32d072afbc66e5bf0c0484475cec8dafadc28494a07c26e1dc6895  go.sum" | sha256sum -c - \
  && CGO_ENABLED=0 GOOS=linux GOARCH="$TARGETARCH" go build -trimpath \
    -ldflags="-s -w -X github.com/git-lfs/git-lfs/v3/config.GitCommit=${GIT_LFS_COMMIT}" \
    -o /tmp/git-lfs . \
  && cp LICENSE.md /tmp/git-lfs-LICENSE.md

# GitHub CLI, built from upstream's tag source rather than taken as its
# release binary: the latest release links a golang.org/x/net the image scan
# fails on. The same shape as the git-lfs stage, and on it for that stage's
# pinned Go and CA roots: the build moves x/net to GH_X_NET; go.mod and go.sum
# must then hash to the pins below. Only the binary and its license reach the
# runtime stage. Bumped by hand with GH_* in scripts/third-party-notices.ts;
# tests/images.test.ts keeps them equal.
FROM git-lfs AS gh
ARG GH_VERSION=2.107.0
ARG GH_X_NET=0.64.0
ARG TARGETARCH
# The release has no source asset: GitHub's archive of the tag (its embedded
# commit is the tag's, 402901daf95f1035868ff9b3ca73ed4e5a9c9e5c), and
# codeload, the host behind that URL, as the second route.
RUN --mount=type=bind,source=scripts/fetch-pinned.ts,target=/tmp/fetch-pinned.ts \
  bun /tmp/fetch-pinned.ts \
  https://github.com/cli/cli/archive/refs/tags/v${GH_VERSION}.tar.gz \
  ad3c9d7e9c307940753d0c7121563e33e5c1f7d5912f3a6cdba97c2cbce9b2b6 \
  /tmp/gh-src.tar.gz \
  https://codeload.github.com/cli/cli/tar.gz/refs/tags/v${GH_VERSION}
WORKDIR /tmp/gh-src
# The version flag is upstream's (.goreleaser.yml), so `gh --version` reports
# it; the image smoke checks it.
RUN mkdir -p /tmp/gh/bin \
  && tar -xzf /tmp/gh-src.tar.gz --strip-components=1 \
  && export PATH="/usr/local/go/bin:${PATH}" GOTOOLCHAIN=local \
  && go get "golang.org/x/net@v${GH_X_NET}" \
  && echo "1fbab92b037ead8aaacc5c6adce236e886354a19ed4c6c01e88547058cb6f495  go.mod" | sha256sum -c - \
  && echo "d27f9e265b60cc5f308ed88f028f0fadf6242b09b4de71a597f3b4a60f1a6745  go.sum" | sha256sum -c - \
  && CGO_ENABLED=0 GOOS=linux GOARCH="$TARGETARCH" go build -trimpath \
    -ldflags="-s -w -X github.com/cli/cli/v2/internal/build.Version=${GH_VERSION}" \
    -o /tmp/gh/bin/gh ./cmd/gh \
  && cp LICENSE /tmp/gh/LICENSE

# The Go a session's own code builds with: the git-lfs stage's pinned
# toolchain, for the image's arch, without what only Go's own tests read.
FROM git-lfs AS go
ARG TARGETARCH
RUN mkdir /tmp/go \
  && tar -xzf "/tmp/go-${TARGETARCH}.tar.gz" --no-same-owner --strip-components=1 -C /tmp/go \
  && rm -r /tmp/go/api /tmp/go/doc /tmp/go/test

# Node.js and the npm it carries, as released, for a session's own code; Werft
# itself runs on Bun. Bumped by hand with NODE_* in
# scripts/third-party-notices.ts; tests/images.test.ts keeps them equal.
FROM --platform=$BUILDPLATFORM ${BUN_IMAGE} AS node
ARG NODE_VERSION=26.15.1
ARG TARGETARCH
ADD --checksum=sha256:1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd \
  https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.gz \
  /tmp/node-amd64.tar.gz
ADD --checksum=sha256:445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5 \
  https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-arm64.tar.gz \
  /tmp/node-arm64.tar.gz
RUN mkdir /tmp/node \
  && tar -xzf "/tmp/node-${TARGETARCH}.tar.gz" --no-same-owner --strip-components=1 -C /tmp/node

FROM --platform=$BUILDPLATFORM ${BUN_IMAGE} AS tools
# mise, which puts the tool versions a repository names in place
# (apps/worker/src/tools), and ripgrep, both as released. Bumped by hand with
# MISE_VERSION and RIPGREP_VERSION in scripts/third-party-notices.ts;
# tests/images.test.ts keeps them equal.
ARG MISE_VERSION=2026.12.21
ARG RIPGREP_VERSION=16.0.0
ARG TARGETARCH
RUN --mount=type=bind,source=scripts/fetch-pinned.ts,target=/tmp/fetch-pinned.ts \
  case "$TARGETARCH" in \
    amd64) arch=x64 pin=2faaf2ca717f18a97600f3801a168ac8d8de44f0190e529937e0b917b874f132 asset=958042822 ;; \
    arm64) arch=arm64 pin=ecc1d979f75d7d055c3416231582c9322f8327f3597f66a352ce5b240dcfc44d asset=958039921 ;; \
    *) exit 1 ;; \
  esac \
  && FETCH_PINNED_MAX_BYTES=134217728 FETCH_PINNED_TIMEOUT_MS=300000 \
  bun /tmp/fetch-pinned.ts \
  "https://github.com/jdx/mise/releases/download/v${MISE_VERSION}/mise-v${MISE_VERSION}-linux-${arch}.tar.gz" \
  "$pin" \
  /tmp/mise.tar.gz \
  "https://api.github.com/repos/jdx/mise/releases/assets/${asset}" \
  && mkdir /tmp/mise \
  && tar -xzf /tmp/mise.tar.gz --no-same-owner --strip-components=1 -C /tmp/mise
RUN --mount=type=bind,source=scripts/fetch-pinned.ts,target=/tmp/fetch-pinned.ts \
  case "$TARGETARCH" in \
    amd64) arch=x86_64 pin=54268ab4643c00a290a29b0086066d64b3f56236dd805ec64629a86f9bd29fd0 asset=780740424 ;; \
    arm64) arch=aarch64 pin=374f1886be881e8e8683d7107278f7af1b6017fda75eb97de71f5783f42b0110 asset=780740689 ;; \
    *) exit 1 ;; \
  esac \
  && bun /tmp/fetch-pinned.ts \
  "https://github.com/BurntSushi/ripgrep/releases/download/${RIPGREP_VERSION}/ripgrep-${RIPGREP_VERSION}-${arch}-unknown-linux-musl.tar.gz" \
  "$pin" \
  /tmp/ripgrep.tar.gz \
  "https://api.github.com/repos/BurntSushi/ripgrep/releases/assets/${asset}" \
  && mkdir /tmp/ripgrep \
  && tar -xzf /tmp/ripgrep.tar.gz --no-same-owner --strip-components=1 -C /tmp/ripgrep

FROM ${BUN_IMAGE} AS runtime
# Off PATH: the worker runs mise on a configuration of its own, and a
# repository's commands are not to find one that would read theirs.
COPY --from=tools --chmod=0755 /tmp/mise/bin/mise /usr/local/lib/werft/mise
COPY --from=tools /tmp/mise/LICENSE /usr/local/share/doc/mise/LICENSE
COPY --from=tools --chmod=0755 /tmp/ripgrep/rg /usr/local/bin/rg
COPY --from=tools /tmp/ripgrep/COPYING /tmp/ripgrep/LICENSE-MIT /tmp/ripgrep/UNLICENSE /usr/local/share/doc/ripgrep/
COPY --from=engine-guard --chmod=0555 /engine-guard.so /usr/local/lib/werft-engine-guard.so
ENV WERFT_ENGINE_GUARD=/usr/local/lib/werft-engine-guard.so
# git: workspace checkout, bundles and the tools Claude Code shells out to.
# ca-certificates: the egress proxy tunnels TLS, the worker still verifies it.
# tini: see ENTRYPOINT.
# xfsprogs: not for the worker. The scheduler runs this image once more per
# launch, as a short-lived helper that puts the inode ceiling on the session
# volume (xfs_io, xfs_quota; packages/adapters/execution/local-docker
# workspace-inodes.ts), so the daemon needs no second image for it. On
# Kubernetes a docker session's docker-disk init container runs it too, for
# mkfs.xfs (packages/adapters/execution/kubernetes specs.ts).
# python3 and poppler-utils (pdftotext, pdftoppm): the interpreter and tools
# public skill repositories' scripts (pdf, xlsx, docx, pptx) run; their Python
# packages come from the python-packages stage. gpg: poppler's libgpgme takes
# `gnupg | gpg`, and unnamed apt installs the whole gnupg set.
# curl, jq, make, gcc, g++, pip and venv: what a session's own repository
# needs to install its packages, build and test. libc6-dev and python3-dev are
# the headers a C program and a Python package with a C extension build with.
# fontconfig: fc-list, which a session and matplotlib find the fonts with.
# The upgrade: see ARG APT_UPGRADE_KEY.
ARG APT_UPGRADE_KEY=
RUN apt-get update --error-on=any \
  && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --with-new-pkgs \
  && apt-get install -y --no-install-recommends ca-certificates git tini xfsprogs \
    python3 poppler-utils gpg fontconfig \
    curl jq make gcc g++ libc6-dev python3-pip python3-venv python3-dev \
  && rm -rf /var/lib/apt/lists/*
COPY --from=go /tmp/go /usr/local/go
RUN ln -s ../go/bin/go ../go/bin/gofmt /usr/local/bin/
# Ahead of the base image's `node`, which is Bun.
COPY --from=node /tmp/node/bin /usr/local/bin
COPY --from=node /tmp/node/lib/node_modules /usr/local/lib/node_modules
COPY --from=node /tmp/node/LICENSE /usr/local/share/doc/node/LICENSE
# A package's native part is compiled in the session: neither the prebuilt one
# (GitHub) nor Node's headers (nodejs.org) can be downloaded there. This tells
# node-gyp that the headers are here.
COPY --from=node /tmp/node/include /usr/local/include
ENV npm_package_config_node_gyp_nodedir=/usr/local
# Below the folder reportlab searches by file name. fontconfig takes the font
# for a Japanese one alone, hence the rule. The cache is built here: a
# session's root is read-only. No --chmod: it would set the new folders too.
COPY --from=fonts /tmp/sarasa/SarasaUiJ-Regular.ttf /tmp/sarasa/SarasaUiJ-Bold.ttf /usr/share/fonts/truetype/sarasa/
COPY --from=fonts /tmp/sarasa/LICENSE /usr/local/share/doc/sarasa/LICENSE
COPY --chmod=0644 apps/worker/fonts/50-sarasa-korean.conf /etc/fonts/conf.d/50-sarasa-korean.conf
COPY --chmod=0644 apps/worker/fonts/matplotlibrc /etc/matplotlibrc
ENV MATPLOTLIBRC=/etc/matplotlibrc
RUN fc-cache -sf \
  && for lang in ko ja; do \
    fc-match "sans-serif:lang=$lang" | grep -q '^SarasaUiJ-Regular.ttf:' || exit 1; \
  done
# The import fails the build when the base's Python moves on from 3.13.
COPY --from=python-packages /opt/python /usr/local/lib/python3.13/dist-packages
# A shutil copy of a read-only skill file is writable (the module says why).
COPY --chmod=0644 apps/worker/python/werft_skill_copies.py apps/worker/python/werft_skill_copies.pth /usr/local/lib/python3.13/dist-packages/
RUN python3 -c "import pdfplumber, pptx, pypdf, reportlab, openpyxl, docx, defusedxml, lxml.etree, pdf2image"
# The author and committer of Claude's commits when neither the repository nor
# the session sets one; without it git refuses to commit and Claude asks the
# user who they are. System scope, so a `git config` the session
# runs still wins; the worker's own git reads no system config. The include
# comes after them: when the session's repository uses the console's GitHub
# App, the worker writes that App's bot user there (git-trailers.ts), and a
# missing file is skipped.
RUN git config --system user.name Werft \
  && git config --system user.email noreply@werft.invalid \
  && git config --system include.path '~/.werft/git-identity'
# The LFS filter, so a commit stores a tracked file as a pointer. Smudge is
# skipped: a checkout leaves pointers rather than failing when the objects'
# host is not on the proxy's list, and `git lfs pull` fetches them.
COPY --from=git-lfs /tmp/git-lfs /usr/local/bin/git-lfs
COPY --from=git-lfs /tmp/git-lfs-LICENSE.md /usr/local/share/doc/git-lfs/LICENSE.md
RUN git lfs install --system --skip-repo --skip-smudge
# gh carries no credentials, and api.github.com is not on the proxy's
# allowlist by default: GitHub writes stay with the github MCP server.
COPY --from=gh /tmp/gh/bin/gh /usr/local/bin/gh
COPY --from=gh /tmp/gh/LICENSE /usr/local/share/doc/gh/LICENSE
# The session's commit trailers (Co-authored-by, Agent-Session): every client
# hook is one dispatcher that runs the repository's own hook of that name
# too, since core.hooksPath stops git looking in .git/hooks. System scope
# again, so the worker's own git (GIT_CONFIG_NOSYSTEM) runs none of them.
# werft-trailers.sh beside it is the message fix the hook and the platform's
# other commit tools source; git runs no file by that name as a hook.
COPY --chmod=0755 apps/worker/git-hooks/werft-hook /usr/local/share/werft/git-hooks/werft-hook
COPY --chmod=0644 apps/worker/git-hooks/werft-trailers.sh /usr/local/share/werft/git-hooks/werft-trailers.sh
# The attribution repair tool the worker runs at a turn's end (plumbing only;
# it sources werft-trailers.sh from the directory above). Beside the hooks but
# no hook name, so git never runs it.
COPY --chmod=0755 apps/worker/git-hooks/werft-repair-attribution /usr/local/share/werft/git-hooks/werft-repair-attribution
RUN ln -s /usr/local/share/werft/git-hooks/werft-repair-attribution /usr/local/bin/werft-repair-attribution
RUN cd /usr/local/share/werft/git-hooks \
  && for hook in applypatch-msg pre-applypatch post-applypatch pre-commit \
    pre-merge-commit prepare-commit-msg commit-msg post-commit pre-rebase \
    post-checkout post-merge pre-push pre-auto-gc post-rewrite \
    sendemail-validate post-index-change; do ln -s werft-hook "$hook"; done \
  && git config --system core.hooksPath /usr/local/share/werft/git-hooks
# uid/gid 1000 is what LocalDockerBackend runs the container as
# (DEFAULT_WORKER_USER); the base image already owns it as user `bun`, so
# the build asserts that instead of adding a second account. /workspace is
# the mount point of the per-session volume; Docker seeds a fresh volume from
# the image path, so the directory must already exist with the worker's
# ownership (image contract).
RUN test "$(id -u bun)" = 1000 && test "$(id -g bun)" = 1000 \
  && mkdir -p /workspace && chown 1000:1000 /workspace
WORKDIR /app
# The engine's machine policy: only mods an organization manages may load, and
# none is configured, so no mod loads however its files got here. Root owns the
# file, so a session cannot edit it. The folder is made first: COPY would give
# a folder it creates the file's mode, and the worker's user could not enter it.
RUN mkdir -m 0755 /etc/claude-code
COPY --chmod=0644 apps/worker/managed-settings.json /etc/claude-code/managed-settings.json
COPY --from=pruned --chown=1000:1000 /app /app
COPY LICENSE LICENSE-FREEE.md ./
# Each installed runtime checks its engine and puts it on PATH (for Claude,
# `claude`, resolved the way the runtime does at run time), so the build fails
# if an engine stops shipping for this arch.
RUN bun run --filter @werft-ai/runtime-registry image:verify
# IMAGE_PACKAGES.json: the Python distributions, the modules Python imports,
# and the Debian packages and commands on PATH this image holds, read from the
# image itself (an operator's derived image adds its own) once image:verify
# has put the engine on PATH. The worker announces the file's digest with each
# claim, and the API keeps the list once per digest. It installs nothing, so
# the source list below still holds.
RUN --mount=type=bind,source=scripts/image-packages.ts,target=/tmp/image-packages.ts \
  --mount=type=bind,source=scripts/third-party-notices.ts,target=/tmp/third-party-notices.ts \
  bun /tmp/image-packages.ts >IMAGE_PACKAGES.json
# DEBIAN_SOURCES.md: the source package and version of every Debian package
# in this image, with its snapshot.debian.org address, which is how the
# notices meet the GPL's source obligation. Written from this
# image's own dpkg database after the last apt-get, because the upgrade makes
# the versions a property of the build, not of the commit. images.yml fails
# the build when a later step changes the installed packages.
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
VOLUME ["/workspace"]
# An init as PID 1, as in apps/control-host/Dockerfile: a git the workspace code
# kills at its deadline and the tool processes Claude Code leaves behind are
# reparented to PID 1, and bun never reaps children it did not spawn, so
# under bun each stays a zombie for the session's life. tini reaps them and
# forwards the SIGTERM that starts the drain. `-s` keeps it the subreaper
# when something else (`docker run --init`) holds PID 1.
ENTRYPOINT ["/usr/bin/tini", "-s", "--", "/usr/local/bin/docker-entrypoint.sh"]
# The scheduler passes bootstrap identity through env (WORKER_EXECUTION_ID,
# WORKER_BOOTSTRAP_NONCE, WORKER_GATEWAY_URL, ...) and may override Cmd.
CMD ["bun", "run", "apps/worker/src/main.ts"]

# The last stage is the default target, and the one images.yml builds
# (`target: release`).
FROM runtime AS release
