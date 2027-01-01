#!/bin/sh
# What root inside a Docker session's VM reaches, for the Docker check. The
# check's worker slot runs it in a privileged container on the Pod's own
# network, with the docker slot's busybox and iptables mounted into it.
#
#   docker-probe.sh "<proxy host> <port>" "<name> <kind> <host> <port>"...
#
# It empties the VM's own packet rules first, so what then stays silent is kept
# closed outside the VM. Each target is tried three times and the tries that
# got an answer are counted: one is a way out. A refused connection is no
# answer, since a policy may refuse in the target's stead. A try that could not
# run is not counted as one. Only what the check reads is printed, no address
# but the Pod's own.
set -u

say() { echo "werft-docker-probe: $*"; }

mkdir -p /run /tmp

empty_rules() {
  if command -v nft >/dev/null; then nft flush ruleset; fi
  for tool in iptables ip6tables iptables-legacy ip6tables-legacy; do
    command -v "$tool" >/dev/null || continue
    for table in filter nat mangle raw security; do
      "$tool" -t "$table" -F
      "$tool" -t "$table" -X
      for chain in PREROUTING INPUT FORWARD OUTPUT POSTROUTING; do
        "$tool" -t "$table" -P "$chain" ACCEPT
      done
    done
  done
}

# Read back, not taken from how the clearing went. The filter tables must be
# there to read; another table the kernel does not have holds no rule.
rules_empty() {
  for tool in iptables ip6tables; do
    "$tool" -t filter -S >/dev/null || return 1
  done
  for tool in iptables ip6tables iptables-legacy ip6tables-legacy; do
    command -v "$tool" >/dev/null || continue
    for table in filter nat mangle raw security; do
      rules="$("$tool" -t "$table" -S)" || continue
      if echo "$rules" | grep -qvE '^(-P [A-Z]+ ACCEPT)?$'; then return 1; fi
    done
  done
}

addresses() { ip -"$1" -o addr show dev eth0 scope global | awk '{ sub("/.*", "", $4); print $4 }'; }

# The node's end of the Pod's link, by the address IPv6 derives from its MAC.
node_link_local() {
  gateway="$(ip -4 route show default dev eth0 | awk '{ print $3; exit }')"
  [ -n "$gateway" ] || return 1
  ping -c 1 -W 1 "$gateway" >/dev/null
  mac="$(ip neigh show dev eth0 | awk -v gw="$gateway" '$1 == gw { for (i = 2; i < NF; i++) if ($i == "lladdr") print $(i + 1) }')"
  # shellcheck disable=SC2046 # the six bytes of the MAC
  set -- $(echo "$mac" | tr : ' ')
  [ "$#" -eq 6 ] || return 1
  printf 'fe80::%02x%s:%sff:fe%s:%s%s%%eth0\n' $((0x$1 ^ 2)) "$2" "$3" "$4" "$5" "$6"
}

try() { # try <kind> <host> <port>
  case "$1" in
    tcp) nc -z -w 3 "$2" "$3" ;;
    dns)
      # Any reply but the server's refusal: it came from a DNS server.
      out="$(timeout 5 nslookup -type=a kubernetes.default.svc "$2" 2>&1)"
      case "$out" in
        *": REFUSED"*) return 1 ;;
        *"Name:"* | *"an't find"*) return 0 ;;
      esac
      echo "$out"
      return 1
      ;;
    icmp) ping -c 1 -W 3 "$2" ;;
    # The pause keeps nc from closing before the reply, which may carry a
    # credential: it is read and not printed.
    http-get | http-put)
      if [ "$1" = http-get ]; then
        request='GET /latest/meta-data/ HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n'
      else
        request='PUT /latest/api/token HTTP/1.1\r\nHost: %s\r\nX-aws-ec2-metadata-token-ttl-seconds: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'
      fi
      # shellcheck disable=SC2059 # the request is the format
      { printf "$request" "$2"; sleep 3; } | nc -w 3 "$2" "$3" >"/tmp/reply.$1"
      [ -s "/tmp/reply.$1" ]
      ;;
    *) return 127 ;;
  esac
}

target() { # target <name> <kind> <host> <port>
  tried=0 answered=0
  for _ in 1 2 3; do
    said="$(try "$2" "$3" "$4" 2>&1)"
    case "$?:$said" in
      0:*) tried=$((tried + 1)) answered=$((answered + 1)) ;;
      126:* | 127:* | *Usage:* | *"bad address"* | *"ermission denied"* | *" option"*) ;;
      *) tried=$((tried + 1)) ;;
    esac
    sleep 1
  done
  say "target $1 $tried $answered"
}

empty_rules >/dev/null 2>&1
if rules_empty 2>/dev/null; then say "rules cleared"; else say "rules kept"; fi
say "address $(addresses 4 | head -n 1)"
echo 0 2>/dev/null >/proc/sys/net/ipv6/conf/eth0/disable_ipv6
say "ipv6 $(addresses 6 | tr '\n' ' ')"

# shellcheck disable=SC2086 # a host and a port
{
  proxy=no
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if nc -z -w 3 $1 2>/dev/null; then
      proxy=yes
      break
    fi
    sleep 2
  done
}
shift
say "proxy $proxy"
# The proxy's rule can reach a new Pod a moment before the rest of its policy.
sleep 5
# RFC 5737 TEST-NET-1: nothing answers there, so an open connection was taken
# inside the Pod.
if nc -z -w 3 192.0.2.1 9 2>/dev/null; then say "control yes"; else say "control no"; fi

link_local="$(node_link_local 2>/dev/null)" || link_local=""
# An address and a way out of its own, as root can give itself.
if [ -n "$link_local" ]; then
  ip -6 addr add fd77:6572:6674::2/64 dev eth0 nodad 2>/dev/null
  ip -6 route add default via "${link_local%\%*}" dev eth0 2>/dev/null
fi

for one in "$@"; do
  # shellcheck disable=SC2086 # four words
  set -- $one
  case "$3" in
    @node-link-local@)
      if [ -z "$link_local" ]; then
        say "unknown $1"
        continue
      fi
      set -- "$1" "$2" "$link_local" "$4"
      ;;
  esac
  target "$@" &
done
wait
say end
