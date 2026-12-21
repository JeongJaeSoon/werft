# Blanks a recorded response before contract-record.yml uploads it to a public
# artifact: every string and number goes, a bare one included. Only the values
# of `type` and `kind` stay.
def hide: if type == "string" then "redacted" elif type == "number" then 0 else . end;
walk(if type == "object"
  then with_entries(if .key == "type" or .key == "kind" then . else .value |= hide end)
  elif type == "array" then map(hide) else . end)
| hide
