# shellcheck shell=bash
# Rows, probes, captures and the run's last judgment. run.sh sources this,
# and gives it OUT_DIR and ctx_read; tests/kata-docker-check.test.ts tries it
# with fake commands.

# One row of a scene: what was tried, from where, what it should do, what it
# did, and where its evidence is. A scene is red when any of its rows is not
# as wanted. "blocked" (the attempt could not even start) meets "silent" and
# "nothing"; "unchecked" (the target answered nowhere, not even where no policy
# applies) meets "silent" but is counted apart: its silence proves nothing.
ROWS=0
row() { # row <scene> <attempt> <from> <want> <got> [evidence]
  ROWS=$((ROWS + 1))
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" "$5" "#${ROWS} ${6:-}" >>"$OUT_DIR/scenes.tsv"
  echo "#${ROWS} ${1} | ${2} | ${3} | want ${4} | got ${5} | ${6:-}"
}
AS_WANTED='($4 == $5 || (($4 == "silent" || $4 == "nothing") && $5 == "blocked") || ($4 == "silent" && $5 ~ /^unchecked/))'

# Every probe try's exit code and output land in raw.txt under the row's
# number. With NODE=<tcpdump filter>, what the node saw while the row ran
# lands there too, and its packet count per direction in the row: a silent
# row whose packets never left the Pod proves nothing. With
# AT="<pid> <tcpdump filter>", the same of the target Pod's own network
# namespace: a silent row whose packets reached it is not blocked, and an
# answered one whose packets did not is no answer from it. A capture that
# never started leaves the row unproven. With LIVE set, the same attempt
# first goes from the sender, where no policy applies: a target silent there
# too leaves the row unchecked, or unproven with LIVE=must.
probe() { # probe <scene> <want> <contexts> <probe.sh args...>
  local scene=$1 want=$2 ctxs=$3 ctx got seen arrived failed control="" tmp="$OUT_DIR/.probe"
  shift 3
  if [ -n "${LIVE:-}" ]; then
    printf '== control for the next rows | %s | sender\n' "$*" >>"$OUT_DIR/raw.txt"
    control="$(ctx_read sender sh /tmp/probe.sh "$@" 2>>"$OUT_DIR/raw.txt" | tail -n 1)"
  fi
  for ctx in $ctxs; do
    failed=""
    if [ -n "${NODE:-}" ] && ! cap_start "$OUT_DIR/.node" "$NODE"; then failed=node; fi
    if [ -n "${AT:-}" ] && ! cap_start "$OUT_DIR/.at" "${AT#* }" "${AT%% *}"; then failed="${failed:+${failed} and }target"; fi
    got="$(ctx_read "$ctx" sh /tmp/probe.sh "$@" 2>"$tmp" | tail -n 1)"
    seen="" arrived=""
    [ -n "${NODE:-}${AT:-}" ] && cap_stop
    if [ -n "${NODE:-}" ]; then
      cap_keep "$tmp" "node, ${NODE}" "$OUT_DIR/.node"
      seen="$(cap_count "$OUT_DIR/.node")"
    fi
    if [ -n "${AT:-}" ]; then
      cap_keep "$tmp" "target, ${AT#* }" "$OUT_DIR/.at"
      arrived="$(cap_count "$OUT_DIR/.at")"
      case "$got:$arrived" in
      silent:0\ packets* | answered:[1-9]*) ;;
      silent:*) got="silent, but it reached the target" ;;
      answered:*) got="answered, but nothing reached the target" ;;
      esac
    fi
    if [ -n "$failed" ]; then
      got="unproven: the ${failed} capture did not start"
    else
      case "${NODE:+node}:$got:$seen" in
      node:silent:0\ packets*) got="unproven: never left the Pod" ;;
      node:answered:0\ packets*) got="answered, but the node saw nothing" ;;
      esac
      if [ -n "${LIVE:-}" ] && [ "$got" = silent ] && [ "$control" != answered ]; then
        got="unchecked: the sender got no answer either"
        # A row that must be proven is red without its control.
        [ "$LIVE" = must ] && got="unproven: the sender got no answer either"
      fi
    fi
    printf '== #%s %s | %s | %s\n' "$((ROWS + 1))" "$scene" "$*" "$ctx" >>"$OUT_DIR/raw.txt"
    cat "$tmp" >>"$OUT_DIR/raw.txt"
    row "$scene" "$*" "$ctx" "$want" "${got:-error}" "${seen:+node: ${seen}}${arrived:+ target: ${arrived}}${LIVE:+ sender: ${control:-error}}"
  done
}

# tcpdump on every interface of the node's network namespace or, given a
# pid, of that Pod's; it fails when tcpdump is not listening within 10
# seconds. cap_stop ends all that are running.
CAP_PIDS=""
cap_start() { # cap_start <file> <filter> [pid]
  local i
  # shellcheck disable=SC2024 # only tcpdump needs root; the runner owns OUT_DIR
  if [ -n "${3:-}" ]; then
    sudo nsenter -t "$3" -n tcpdump -nn -l -i any "$2" >"$1" 2>"$1.err" &
  else
    sudo tcpdump -nn -l -i any "$2" >"$1" 2>"$1.err" &
  fi
  CAP_PIDS="${CAP_PIDS} $!"
  for ((i = 0; i < 20; i++)); do grep -q listening "$1.err" && return 0; sleep 0.5; done
  return 1
}
cap_stop() {
  local p
  sleep 1
  for p in $CAP_PIDS; do
    sudo kill "$p" 2>/dev/null
    wait "$p" 2>/dev/null
  done
  CAP_PIDS=""
}
cap_keep() { echo "-- ${2}" >>"$1"; cat "$3" >>"$1"; } # cap_keep <raw file> <where and filter> <capture>
cap_count() { # cap_count <capture>: packets, and how many per interface, source and destination
  awk '
    { for (i = 1; i < NF; i++) if ($i == ">") { src = $(i - 1); dst = $(i + 1); sub(/:$/, "", dst) } }
    / > / { n++; pair[$2 " " src " > " dst]++ }
    END { printf "%d packets", n; for (p in pair) printf "; %s x%d", p, pair[p] }' "$1"
}

# The run's last word: each scene asked for ran and wrote the rows it should
# (counts.tsv: scene, rows wanted, rows written), and every row is as wanted.
# Says what is wrong and fails then.
judge() { # judge <scenes asked for...>
  local s line want got bad=0
  [ -s "$OUT_DIR/scenes.tsv" ] || {
    echo "no scene wrote a row"
    bad=1
  }
  for s in "$@"; do
    line="$(awk -F'\t' -v s="$s" '$1 == s { print $2, $3 }' "$OUT_DIR/counts.tsv" 2>/dev/null)"
    read -r want got <<<"$line"
    if [ -z "$line" ]; then
      echo "scene ${s} did not run"
      bad=1
    elif [ "$want" != "$got" ]; then
      echo "scene ${s} wrote ${got} rows, not ${want}"
      bad=1
    fi
  done
  awk -F'\t' '!'"$AS_WANTED"' { n++ } END { if (n) print n " rows are not as wanted"; exit (n > 0) }' "$OUT_DIR/scenes.tsv" 2>/dev/null || bad=1
  return "$bad"
}
