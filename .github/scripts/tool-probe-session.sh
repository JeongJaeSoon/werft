#!/usr/bin/env bash
# In the worker image, limited as a session is: how long each tool takes to
# arrive and unpack, what mise does with a lock alone, and whether a virtual
# environment works from a linked Python.
base=http://egress-proxy:3129/packages
gh="$base/github/_token/on"
declare -A url=(
  [node]="$base/node/_token/on/v22.20.0/node-v22.20.0-linux-x64.tar.gz"
  [python]="$gh/astral-sh/python-build-standalone/releases/download/20251014/cpython-3.13.9%2B20251014-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz"
  [ruby]="$gh/jdx/ruby/releases/download/3.4.7/ruby-3.4.7.x86_64_linux.tar.gz"
  [bun]="$gh/oven-sh/bun/releases/download/bun-v1.3.0/bun-linux-x64.zip"
  [deno]="$gh/denoland/deno/releases/download/v2.5.0/deno-x86_64-unknown-linux-gnu.zip"
  [uv]="$gh/astral-sh/uv/releases/download/0.9.0/uv-x86_64-unknown-linux-gnu.tar.gz"
  [actionlint]="$gh/rhysd/actionlint/releases/download/v1.7.7/actionlint_1.7.7_linux_amd64.tar.gz"
  [shellcheck]="$gh/koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.linux.x86_64.tar.xz"
  [golangci-lint]="$gh/golangci/golangci-lint/releases/download/v2.5.0/golangci-lint-2.5.0-linux-amd64.tar.gz"
  [hugo]="$gh/gohugoio/hugo/releases/download/v0.151.0/hugo_0.151.0_linux-amd64.tar.gz"
)
cd /workspace && mkdir -p one all out
now() { date +%s.%N; }
since() { awk -v a="$1" -v b="$(now)" 'BEGIN{printf "%.1f", b-a}'; }
unpack() {
  mkdir -p "out/$1"
  case "$2" in
    zip) python3 -m zipfile -e "$3" "out/$1" ;;
    *) tar -xf "$3" -C "out/$1" ;;
  esac
}

echo "== one at a time: download, unpack"
for name in "${!url[@]}"; do
  from=$(now)
  code=$(curl -sS -o "one/$name" -w '%{http_code}' "${url[$name]}")
  took=$(since "$from"); from=$(now)
  kind=tar; [[ "${url[$name]}" == *.zip ]] && kind=zip
  unpack "$name" $kind "one/$name" || echo "unpack failed: $name"
  echo "$name status=$code bytes=$(stat -c %s "one/$name") download=${took}s unpack=$(since "$from")s"
done

echo "== all at once"
from=$(now)
for name in "${!url[@]}"; do curl -sS -o "all/$name" "${url[$name]}" & done
wait
echo "all ${#url[@]} files in $(since "$from")s"

echo "== last-modified as the route relays it"
curl -sSI "${url[ruby]}" | grep -iE '^(HTTP|last-modified)'
curl -sSI "${url[node]}" | grep -iE '^(HTTP|last-modified)'

echo "== outside the repository the address names"
curl -sS -o /dev/null -w 'direct github.com: %{http_code}\n' --proxy http://egress-proxy:3128 https://github.com/koalaman/shellcheck || true
curl -sS -o /dev/null -w 'direct assets host: %{http_code}\n' --proxy http://egress-proxy:3128 https://release-assets.githubusercontent.com/ || true

echo "== linked Python"
real=/workspace/out/python/python/bin
mkdir -p linked wrapped
ln -s "$real/python3.13" linked/python3; ln -s "$real/python3.13" linked/python
printf '#!/bin/sh\nexec "%s" "$@"\n' "$real/python3.13" > wrapped/python3; chmod +x wrapped/python3
for way in linked wrapped; do
  echo "-- $way"
  (
    PATH="/workspace/$way:$PATH"
    python3 -c 'import sys,ssl,sqlite3; print(sys.version.split()[0], sys.prefix, sys._base_executable)'
    from=$(now)
    python3 -m venv "venv-$way" && echo "venv in $(since "$from")s"
    cat "venv-$way/pyvenv.cfg"; ls -l "venv-$way/bin/" | grep python
    "venv-$way/bin/python" -c 'import sys,ssl,sqlite3; print("in venv", sys.version.split()[0], sys.prefix, sys.base_prefix)'
    "venv-$way/bin/pip" --version
  )
done
echo "-- pip through a link to the real script"
ln -s "$real/pip3" linked/pip3; PATH="/workspace/linked:$PATH" pip3 --version

echo "== linked Ruby and Node"
ruby=$(find out/ruby -type f -name ruby -path '*bin*' | head -1); echo "$ruby"
ln -s "/workspace/$ruby" linked/ruby
ln -s "/workspace/$(dirname "$ruby")/bundle" linked/bundle
PATH="/workspace/linked:$PATH" ruby -ropenssl -ryaml -e 'puts RUBY_VERSION, Gem.dir, OpenSSL::OPENSSL_LIBRARY_VERSION'
PATH="/workspace/linked:$PATH" bundle --version
ln -s /workspace/out/node/*/bin/npm linked/npm; ln -s /workspace/out/node/*/bin/node linked/node
PATH="/workspace/linked:$PATH" npm --version

echo "== mise, locked, with nothing but those two hosts"
mkdir -p mise/cwd && cd mise/cwd || exit 1
cat > mise.toml <<'E'
[tools]
python = "3.13.9"
node = "22.20.0"
ruby = "3.4.7"
bun = "1.3.0"
ripgrep = "15.1.0"
E
cat > mise.lock <<E
[[tools.python]]
version = "3.13.9"
backend = "core:python"
[tools.python."platforms.linux-x64"]
checksum = "sha256:c0ccda275948c79996e46993c2c5476ff5cca606dee530f1dea712179131b348"
url = "https://github.com/astral-sh/python-build-standalone/releases/download/20251014/cpython-3.13.9%2B20251014-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz"
[[tools.node]]
version = "22.20.0"
backend = "core:node"
[tools.node."platforms.linux-x64"]
checksum = "sha256:$(sha256sum /workspace/one/node | cut -d' ' -f1)"
url = "https://nodejs.org/dist/v22.20.0/node-v22.20.0-linux-x64.tar.gz"
[[tools.ruby]]
version = "3.4.7"
backend = "core:ruby"
[tools.ruby."platforms.linux-x64"]
checksum = "sha256:b1bde043ce3cef568f0bdede4d1f05c20443a24d8da3631bb9e96e4c5adeb702"
url = "https://github.com/jdx/ruby/releases/download/3.4.7/ruby-3.4.7.x86_64_linux.tar.gz"
[[tools.bun]]
version = "1.3.0"
backend = "core:bun"
[tools.bun."platforms.linux-x64"]
checksum = "sha256:60c39d92b8bd090627524c98b3012f0c08dc89024cfdaa7c9c98cb5fd4359376"
url = "https://github.com/oven-sh/bun/releases/download/bun-v1.3.0/bun-linux-x64.zip"
[[tools.ripgrep]]
version = "15.1.0"
backend = "aqua:BurntSushi/ripgrep"
[tools.ripgrep."platforms.linux-x64"]
url = "https://github.com/BurntSushi/ripgrep/releases/download/15.1.0/ripgrep-15.1.0-x86_64-unknown-linux-musl.tar.gz"
E
export MISE_DATA_DIR=/workspace/mise/data MISE_CACHE_DIR=/workspace/mise/cache MISE_CONFIG_DIR=/workspace/mise/config MISE_STATE_DIR=/workspace/mise/state
export MISE_YES=1 MISE_LOCKFILE=1 MISE_TRUSTED_CONFIG_PATHS=/workspace/mise/cwd MISE_USE_VERSIONS_HOST=0
export MISE_URL_REPLACEMENTS="{\"https://nodejs.org/dist/\":\"$base/node/_token/on/\",\"https://github.com/\":\"$gh/\"}"
for tool in python node ruby bun ripgrep; do
  from=$(now)
  timeout 90 mise install --locked "$tool" > "$tool.log" 2>&1
  echo "mise $tool exit=$? in $(since "$from")s: $(grep -vE '░|█|^$' "$tool.log" | tail -2 | cut -c1-240 | tr '\n' ' ')"
done
true
