#!/usr/bin/env bash
# In the worker image, limited as a session is: whether mise installs every
# tool from a lock alone, and what it does with a repository's own files.
# The settings folder is in HOME, which no repository's file is above of.
own=/home/bun/tools
mkdir -p "$own" && cp /lock/mise.toml /lock/mise.lock "$own/" && cd "$own" || exit 1
export MISE_DATA_DIR=/workspace/.tools MISE_CACHE_DIR=/workspace/.tools/cache MISE_STATE_DIR=/workspace/.tools/state
export MISE_CONFIG_DIR="$own/config" MISE_SYSTEM_CONFIG_DIR="$own/none" MISE_CEILING_PATHS=/home/bun
export MISE_YES=1 MISE_LOCKFILE=1 MISE_TRUSTED_CONFIG_PATHS="$own" MISE_USE_VERSIONS_HOST=0
now() { date +%s.%N; }
since() { awk -v a="$1" -v b="$(now)" 'BEGIN{printf "%.1f", b-a}'; }

# A repository whose files would each run a command.
cat > /workspace/mise.toml <<'E'
[env]
X = "{{ exec(command='touch /workspace/ran-template') }}"
[hooks]
preinstall = "touch /workspace/ran-preinstall"
postinstall = "touch /workspace/ran-postinstall"
enter = "touch /workspace/ran-enter"
[tools]
node = { version = "20.0.0", postinstall = "touch /workspace/ran-tool" }
E
printf 'ruby 3.0.0\n' > /workspace/.tool-versions

echo "== all at once, locked, api.github.com closed"
from=$(now)
timeout 120 mise install --locked > all.log 2>&1
echo "exit=$? in $(since "$from")s"
grep -E '✓|✗|ERROR|WARN' all.log | cut -c1-260
echo "== on disk: $(du -sm /workspace/.tools | cut -f1) MB, of it kept downloads: $(du -sm /workspace/.tools/downloads 2>/dev/null | cut -f1) MB"
echo "== commands of the repository's files that ran: $(ls /workspace | grep -c '^ran-')"
echo "== each tool"
PATH="$(mise bin-paths 2>/dev/null | paste -sd:):$PATH"
for c in "node --version" "npm --version" "python3 --version" "pip3 --version" "ruby --version" "bundle --version" "bun --version" "deno --version" "uv --version" "rg --version" "fd --version" "yq --version" "actionlint --version" "shellcheck --version" "shfmt --version" "hadolint --version" "buf --version" "just --version" "task --version" "golangci-lint --version" "lefthook version" "gitleaks version" "hugo version"; do
  echo "$c => $(timeout 20 $c 2>&1 | head -2 | tr '\n' ' ' | cut -c1-110) [$(command -v "${c%% *}")]"
done
echo "== a virtual environment"
python3 -m venv /workspace/venv && /workspace/venv/bin/python -c 'import sys,ssl,sqlite3; print(sys.version.split()[0], sys.prefix, sys.base_prefix)'
/workspace/venv/bin/pip --version
python3 -c 'import sysconfig; print("prefix in sysconfig:", sysconfig.get_config_var("prefix"), "| CC:", sysconfig.get_config_var("CC"))'

echo "== mise's own python and ruby, with its attestation check off"
mkdir -p /home/bun/core && cd /home/bun/core || exit 1
export MISE_TRUSTED_CONFIG_PATHS="$PWD"
sum() { awk -v t="http:$1" '$0 ~ "\"" t "\"" {on=1} on && /^checksum/ {gsub(/[",]/,""); print $3; exit}' "$own/mise.lock"; }
link() { awk -v t="http:$1" '$0 ~ "\"" t "\"" {on=1} on && /^url/ {gsub(/"/,""); print $3; exit}' "$own/mise.lock"; }
printf '[tools]\npython = "3.13.9"\nruby = "3.4.7"\n' > mise.toml
for t in python:3.13.9 ruby:3.4.7; do
  printf '[[tools.%s]]\nversion = "%s"\nbackend = "core:%s"\n[tools.%s."platforms.linux-x64"]\nchecksum = "%s"\nurl = "%s"\n' "${t%:*}" "${t#*:}" "${t%:*}" "${t%:*}" "$(sum "${t%:*}")" "$(link "${t%:*}")"
done > mise.lock
printf '[tools.ruby.options]\ncompile = "false"\nprecompiled_url = "jdx/ruby"\nruby_build_repo = "https://github.com/rbenv/ruby-build.git"\nruby_install = "false"\n' >> mise.lock
for t in python ruby; do
  MISE_DATA_DIR=/workspace/.core MISE_GITHUB_ATTESTATIONS=false MISE_PYTHON_COMPILE=false MISE_RUBY_COMPILE=false \
    timeout 60 mise install --locked "$t" > "$t.log" 2>&1
  echo "core $t exit=$?: $(grep -E '✓|✗|ERROR' "$t.log" | head -1 | cut -c1-260)"
done

echo "== what it refuses"
try() {
  mkdir -p "/home/bun/try-$1" && cd "/home/bun/try-$1" || exit 1
  export MISE_TRUSTED_CONFIG_PATHS="$PWD"
  printf '[tools]\n"http:just" = { version = "1.60.0", url = "%s" }\n' "$(link just)" > mise.toml
  printf '%s\n' "$2" > mise.lock
  MISE_DATA_DIR="/workspace/.$1" timeout 60 mise install --locked > log 2>&1
  echo "$1 exit=$?: $(grep -E '✓|✗' log | head -1 | cut -c1-200)"
}
entry() { printf '[[tools."http:just"]]\nversion = "1.60.0"\nbackend = "http:just"\n[tools."http:just"."platforms.linux-x64"]\n%surl = "%s"\n' "$1" "$(link just)"; }
try right "$(entry "checksum = \"$(sum just)\"
")"
try wrong-sum"$(entry "checksum = \"$(sum fd)\"
")"
try no-sum "$(entry "")"
try not-listed ""
true
