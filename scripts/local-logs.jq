# Reader-side view of one-line JSON logs; a line that is not JSON passes through.
#   scripts/local.sh logs [service...]
# Control characters in record text become \uXXXX, so a logged escape sequence
# cannot drive the terminal; the layout's own newlines are added outside it.
def hex4: "0123456789abcdef" as $d
  | [. / 4096, . / 256, . / 16, .] | map(floor % 16 | $d[.:.+1]) | join("");
def safe: gsub("(?<c>[\\x{0}-\\x{1f}\\x{7f}-\\x{9f}])"; "\\u" + (.c | explode[0] | hex4));

. as $line
| try (
    fromjson
    | ("\(.timestamp[11:23]) \(.level | ascii_upcase) \(.service // "-") "
       + (if .event then "[\(.event)] " else "" end)
       + (.message // "")
       + ([.session_id, .turn_id, .request_id] | map(select(. != null) | tostring)
          | if length > 0 then "  (" + join(" ") + ")" else "" end)
       | safe)
      + (if .error then "\n    " + ("\(.error.kind // "Error"): \(.error.message // "")" | safe) else "" end)
      + (if .fields then "\n    " + (.fields | tojson | safe) else "" end)
  ) catch $line
