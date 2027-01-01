#!/usr/bin/env bash
# Fails when a Docker daemon holds an image that may have come from Docker Hub.
# An image named as on Docker Hub passes only on a daemon that still is as
# .github/actions/registry-mirror leaves it: mirror.gcr.io for its mirror and
# no way to Docker Hub, so the mirror is where the image came from, and only
# when it was pulled by digest. It looks at what was actually pulled, so it covers a pull however it was made — a
# service, a `docker run` in a step, or a suite calling the Engine API with a
# name no static check recognizes.
#
# usage: assert-no-docker-hub-images.sh <docker command...>
#   e.g. assert-no-docker-hub-images.sh docker
#        HUB_RESOLVE="docker exec apq getent hosts registry-1.docker.io" \
#          assert-no-docker-hub-images.sh env DOCKER_HOST=unix:///tmp/apq/docker.sock docker
# HUB_RESOLVE prints where that daemon resolves Docker Hub.
set -euo pipefail

# Judged by where each image was pulled from, i.e. its RepoDigests. An image
# built on the daemon has none and is skipped. What it was built FROM is not
# reliably listed (BuildKit need not register the base as an image), so a
# build step must name its base by digest itself. Each digest is listed with
# the image's tags: a pull by digest leaves no tag of that repository.
#
# Assignments, so a daemon that cannot answer fails here rather than
# reading as an empty, clean list.
ids=$("$@" images --quiet --no-trunc | sort -u)
listing=""
if [ -n "$ids" ]; then
  # shellcheck disable=SC2086 # one argument per id
  listing=$("$@" image inspect --format '{{$tags := .RepoTags}}{{range .RepoDigests}}{{.}}{{range $tags}} {{.}}{{end}}{{println}}{{end}}' $ids)
fi
echo "pulled images on this daemon:"
echo "${listing:-(none)}" | sed 's/^/  /'

mirrors=$("$@" info --format '{{.RegistryConfig.Mirrors}}')
# Nothing resolved is not a block: the daemon would ask DNS.
hub=$(${HUB_RESOLVE:-getent hosts registry-1.docker.io} | awk '{print $1}') || hub=""
blocked=""
if [[ "$mirrors" == *https://mirror.gcr.io/* ]] && [ -n "$hub" ] &&
  ! grep -qvxE '127\.0\.0\.1|::1' <<<"$hub"; then
  blocked=1
fi
echo "mirrors=${mirrors} docker-hub=${hub//$'\n'/,}"

failed=0
while read -r pulled tags; do
  [ -n "$pulled" ] || continue
  repository=${pulled%@*}
  first=${repository%%/*}
  # Docker's own rule: a first component is a registry host only when it has
  # a dot or a port, or is localhost; otherwise the name is on Docker Hub.
  if [ "$first" != "$repository" ] && { [[ "$first" == *[.:]* ]] || [ "$first" = localhost ]; }; then
    case "$first" in
    docker.io | index.docker.io | registry-1.docker.io) ;;
    *) continue ;;
    esac
  fi
  if [ -z "$blocked" ]; then
    echo "::error::${repository} may have come from Docker Hub; use .github/actions/registry-mirror before anything pulls"
  elif [[ " $tags" == *" ${repository}:"* ]]; then
    echo "::error::${repository} was pulled by tag; name it by digest"
  else
    continue
  fi
  failed=1
done <<<"$listing"
exit "$failed"
