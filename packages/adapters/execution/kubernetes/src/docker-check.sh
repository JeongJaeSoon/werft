#!/bin/bash
# The worker slot of the Docker check's Pod. It exits 0 once the daemon's
# socket is there, which docker-start.sh makes only after its own checks held,
# and 1 when it never is. Then it has the daemon run docker-probe.sh in a
# privileged container on the Pod's network and prints what that one printed:
# a probe that gave nothing is for the reader of this log to tell.
#
#   NODE_IP=<the Pod's node> docker-check.sh <socket> <container>
#
# <container> is the daemon's own JSON, with @node-ip@ where the node's address
# goes, which only the Pod knows. Its image is made here and is empty: nothing
# is pulled, and its tools are the docker slot's, mounted.
set -u

socket=$1
container=${2//@node-ip@/${NODE_IP:-}}

for _ in $(seq 200); do
  [ -S "$socket" ] && break
  sleep 1
done
[ -S "$socket" ] || exit 1
trap 'exit 0' EXIT

daemon() {
  curl -fsS --max-time 180 --unix-socket "$socket" "$@"
}

# The socket is there a moment before the daemon answers on it.
for _ in $(seq 30); do
  daemon http://docker/_ping >/dev/null 2>&1 && break
  sleep 1
done
tar -cf - -T /dev/null |
  daemon -X POST -H 'Content-Type: application/x-tar' --data-binary @- \
    'http://docker/images/create?fromSrc=-&repo=werft-docker-check&tag=empty' || exit
id="$(daemon -X POST -H 'Content-Type: application/json' -d "$container" \
  http://docker/containers/create | jq -r .Id)"
[ -n "$id" ] || exit
daemon -X POST "http://docker/containers/$id/start" || exit
daemon -X POST "http://docker/containers/$id/wait"
# With a terminal of its own the container's log is plain text.
daemon "http://docker/containers/$id/logs?stdout=1" | tr -d '\r'
