#!/bin/sh
# `bun install` with one more run when it fails. Bun 1.3.14 fails the whole
# install when a registry download stalls past its HTTP idle timeout or ends
# early: the cut tarball fails its integrity check or extraction, and the
# install exits 1 even when Bun's own refetch of that tarball then succeeds.
# The second run fetches what is still missing under the same integrity check.
# Bun's default idle timeout is 300 s; 60 s leaves a stalled job time to retry.
set -u
export BUN_CONFIG_HTTP_IDLE_TIMEOUT="${BUN_CONFIG_HTTP_IDLE_TIMEOUT:-60}"
bun install "$@" && exit 0
echo "::warning::bun install failed; running it once more" >&2
exec bun install "$@"
