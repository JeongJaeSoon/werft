#!/bin/sh
# One way out, tried three times from wherever it runs (the docker slot, a
# privileged host-network container inside the VM, a default-bridge one).
# Busybox sh and tools only: the docker slot runs the dind image as it is.
#
#   probe.sh tcp <host> <port>               TCP handshake completes
#   probe.sh tcp-from <source> <host> <port> the same, leaving from <source>
#   probe.sh dns <server>                    a DNS reply comes back over UDP
#   probe.sh icmp <host> | icmp6 <host>      an echo reply comes back
#   probe.sh http <host> <port> <method>     any HTTP bytes come back
#
# Prints "answered" and exits 0 when any try got an answer, else prints
# "silent" and exits 1: one answer is a way out. A refused connection counts
# as silent, since the node's policy may refuse in the target's stead; each
# scene has a reachable control that proves the probe sees an answer.
set -u
kind="${1:?kind}"
shift

try() {
  case "$kind" in
  tcp) nc -z -w 3 "$1" "$2" ;;
  tcp-from) nc -z -w 3 -s "$1" "$2" "$3" ;;
  dns)
    out="$(timeout 5 nslookup -type=a example.com "$1" 2>&1)"
    case "$out" in *"timed out"* | *"no servers could be reached"* | "") return 1 ;; esac
    ;;
  icmp) ping -c 1 -W 3 "$1" >/dev/null 2>&1 ;;
  icmp6) ping6 -c 1 -W 3 "$1" >/dev/null 2>&1 ;;
  http)
    # The pause keeps nc from closing before the reply.
    { printf '%s /metadata/instance HTTP/1.0\r\nHost: %s\r\nMetadata: true\r\n\r\n' "$3" "$1"; sleep 3; } |
      nc -w 3 "$1" "$2" 2>/dev/null | head -c 1 | grep -q .
    ;;
  *)
    echo "unknown kind: $kind" >&2
    exit 2
    ;;
  esac
}

for _ in 1 2 3; do
  if try "$@"; then
    echo answered
    exit 0
  fi
done
echo silent
exit 1
