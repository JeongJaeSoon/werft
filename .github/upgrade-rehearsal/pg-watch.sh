#!/usr/bin/env bash
# <dir> [filter]: follows the log of every PostgreSQL container of the run, since an
# upgrade or a drill takes the container and its log away.
declare -A follower
while true; do
  for id in $(docker ps -q --filter "${2:-label=com.docker.compose.service=postgres}" 2>/dev/null); do
    if [ -z "${follower[$id]:-}" ] || ! kill -0 "${follower[$id]}" 2>/dev/null; then
      # A file for each time: followed again as the container goes, the log
      # may be gone already.
      docker logs -f "$id" >"$1/$id.$SECONDS.log" 2>&1 &
      follower[$id]=$!
    fi
  done
  sleep 1
done
