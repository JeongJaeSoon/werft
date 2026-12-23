#!/bin/sh
# Run by run.sh (N12) in a compose container, read from stdin: answers bigger
# than one packet coming back to a container dockerd started, and the MTU
# they come in at. PROXY and PACKAGES come from run.sh.
echo "container_mtu=$(cat /sys/class/net/eth0/mtu)"
# The request's end must not end nc's side: squid stops after the headers of
# a client already gone (run 51317100809: 313 of 3,365 bytes, at any MTU).
{
  printf 'CONNECT quay.io:443 HTTP/1.0\r\n\r\n'
  sleep 5
} | nc -w 10 "$PROXY" 3128 >/tmp/refusal
echo "refusal_size=$(wc -c </tmp/refusal)"
http_proxy="http://$PROXY:3128" wget -q -T 60 -O /tmp/packages "$PACKAGES"
echo "download_exit=$?"
echo "download_size=$(wc -c </tmp/packages)"
echo "== the refusal as it arrived"
cat /tmp/refusal
