#!/usr/bin/env bash
# Print GET /meta → rejectSpikeSilenceCmd (canonical reject-spike mute command).
# Requires a reachable API. Never prints secrets.
set -euo pipefail

API_URL="${API_URL:-http://localhost:3001}"

meta="$(curl -sf "$API_URL/meta")" || {
  echo "GET $API_URL/meta failed — is the API up?" >&2
  exit 1
}

cmd="$(
  printf '%s' "$meta" | python3 -c '
import json,sys
d=json.load(sys.stdin)
cmd=d.get("rejectSpikeSilenceCmd")
if not isinstance(cmd, str) or not cmd.strip():
    sys.exit(2)
print(cmd.strip())
'
)" || {
  echo "GET $API_URL/meta missing rejectSpikeSilenceCmd" >&2
  exit 1
}

printf '%s\n' "$cmd"
