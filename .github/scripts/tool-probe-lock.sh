#!/usr/bin/env bash
# On the runner: writes the mise.toml and mise.lock that CI would, every tool
# through mise's `http` backend, which knows nothing of the tool but its file.
set -euo pipefail
out="$1"
mkdir -p "$out/dl"
route=http://egress-proxy:3129/packages
# name | version | route | path | options
cat > "$out/tools" <<'E'
node|22.20.0|node|v22.20.0/node-v22.20.0-linux-x64.tar.gz|strip_components = 1, bin_path = "bin"
python|3.13.9|github|astral-sh/python-build-standalone/releases/download/20251014/cpython-3.13.9%2B20251014-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz|strip_components = 1, bin_path = "bin"
ruby|3.4.7|github|jdx/ruby/releases/download/3.4.7/ruby-3.4.7.x86_64_linux.tar.gz|strip_components = 1, bin_path = "bin"
bun|1.5.0|github|oven-sh/bun/releases/download/bun-v1.5.0/bun-linux-x64.zip|strip_components = 1
deno|2.9.10|github|denoland/deno/releases/download/v2.9.10/deno-x86_64-unknown-linux-gnu.zip|
uv|0.14.0|github|astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz|strip_components = 1
ripgrep|16.0.0|github|BurntSushi/ripgrep/releases/download/16.0.0/ripgrep-16.0.0-x86_64-unknown-linux-musl.tar.gz|strip_components = 1
fd|10.5.2|github|sharkdp/fd/releases/download/v10.5.2/fd-v10.5.2-x86_64-unknown-linux-musl.tar.gz|strip_components = 1
yq|4.55.1|github|mikefarah/yq/releases/download/v4.55.1/yq_linux_amd64|bin = "yq"
actionlint|1.7.12|github|rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz|strip_components = 0
shellcheck|0.11.0|github|koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.linux.x86_64.tar.xz|strip_components = 1
shfmt|3.15.0|github|mvdan/sh/releases/download/v3.15.0/shfmt_v3.15.0_linux_amd64|bin = "shfmt"
hadolint|2.20.0|github|hadolint/hadolint/releases/download/v2.20.0/hadolint-linux-x86_64|bin = "hadolint"
buf|1.76.0|github|bufbuild/buf/releases/download/v1.76.0/buf-Linux-x86_64|bin = "buf"
just|1.60.0|github|casey/just/releases/download/1.60.0/just-1.60.0-x86_64-unknown-linux-musl.tar.gz|strip_components = 0
task|3.55.0|github|go-task/task/releases/download/v3.55.0/task_linux_amd64.tar.gz|strip_components = 0
golangci-lint|2.16.0|github|golangci/golangci-lint/releases/download/v2.16.0/golangci-lint-2.16.0-linux-amd64.tar.gz|strip_components = 1
lefthook|2.3.3|github|evilmartians/lefthook/releases/download/v2.3.3/lefthook_2.3.3_Linux_x86_64|bin = "lefthook"
gitleaks|8.30.1|github|gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz|strip_components = 0
hugo|0.174.0|github|gohugoio/hugo/releases/download/v0.174.0/hugo_0.174.0_linux-amd64.tar.gz|strip_components = 0
E
echo '[tools]' > "$out/mise.toml"
while IFS='|' read -r name version from path options; do
  origin=https://github.com; [ "$from" = node ] && origin=https://nodejs.org/dist
  echo "\"http:$name\" = { version = \"$version\", url = \"$origin/$path\"${options:+, $options} }" >> "$out/mise.toml"
done < "$out/tools"
: > "$out/mise.lock"
(cd "$out" && time env MISE_LOCKFILE=1 MISE_YES=1 MISE_TRUSTED_CONFIG_PATHS="$out" \
  "$RUNNER_TEMP/mise/$MISE" lock --platform linux-x64 2>&1 | tail -3)
sed -i -e "s#https://github.com/#$route/github/_token/on/#" -e "s#https://nodejs.org/dist/#$route/node/_token/on/#" "$out/mise.toml" "$out/mise.lock"
rm -r "$out/dl"
cat "$out/mise.lock" | head -40
chmod -R a+rX "$out"
