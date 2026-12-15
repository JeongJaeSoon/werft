# Reader-side view of one-line JSON logs; a line that is not JSON passes through.
#   scripts/local.sh logs [service...]
. as $line
| try (
    fromjson
    | "\(.timestamp[11:23]) \(.level | ascii_upcase) \(.service // "-") "
      + (if .event then "[\(.event)] " else "" end)
      + (.message // "")
      + ([.session_id, .turn_id, .request_id] | map(select(. != null) | tostring)
         | if length > 0 then "  (" + join(" ") + ")" else "" end)
      + (if .error then "\n    \(.error.kind // "Error"): \(.error.message // "")" else "" end)
      + (if .fields then "\n    " + (.fields | tojson) else "" end)
  ) catch $line
