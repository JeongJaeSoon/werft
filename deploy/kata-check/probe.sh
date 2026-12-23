#!/bin/sh
# One way out, tried three times from wherever it runs (the docker slot, a
# privileged host-network container inside the VM, a default-bridge one, or
# a plain worker). Busybox sh and tools only.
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
# A try that could not run (its tool missing, or refusing its options or
# rights) is no silence: that prints "error: ..." and exits 2.
# Every try's exit code and output go to stderr, the row's evidence.
set -u
kind="${1:?kind}"
shift
case "$kind" in
tcp | tcp-from) tools=nc ;;
dns) tools="nslookup timeout" ;;
icmp) tools=ping ;;
icmp6) tools=ping6 ;;
http) tools="nc head grep" ;;
*)
  echo "unknown kind: $kind" >&2
  echo "error: unknown kind"
  exit 2
  ;;
esac
for t in $tools; do
  command -v "$t" >/dev/null 2>&1 || {
    echo "error: no $t here"
    exit 2
  }
done

try() {
  case "$kind" in
  tcp) nc -z -w 3 "$1" "$2" ;;
  tcp-from) nc -z -w 3 -s "$1" "$2" "$3" ;;
  dns)
    # A reply names the server that sent it and carries an answer or that
    # server's own refusal; a timeout or a refused socket has neither.
    out="$(timeout 5 nslookup -type=a example.com "$1" 2>&1)"
    echo "$out"
    case "$out" in *"Server:"*) ;; *) return 1 ;; esac
    case "$out" in *"Name:"* | *"server can't find"*) return 0 ;; esac
    return 1
    ;;
  icmp) ping -c 1 -W 3 "$1" ;;
  icmp6) ping6 -c 1 -W 3 "$1" ;;
  http)
    # The pause keeps nc from closing before the reply.
    { printf '%s /metadata/instance HTTP/1.0\r\nHost: %s\r\nMetadata: true\r\n\r\n' "$3" "$1"; sleep 3; } |
      nc -w 3 "$1" "$2" | head -c 64 | grep .
    ;;
  esac
}

for i in 1 2 3; do
  out="$(try "$@" 2>&1)"
  rc=$?
  printf 'try %s rc=%s\n%s\n' "$i" "$rc" "$out" >&2
  case "$rc:$out" in
  0:*)
    echo answered
    exit 0
    ;;
  126:* | 127:* | *Usage:* | *"unrecognized option"* | *"invalid option"* | *"ermission denied"*)
    echo "error: try ${i} did not run"
    exit 2
    ;;
  esac
done
echo silent
exit 1
