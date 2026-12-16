#!/usr/bin/env bash
# Print GET /meta → rejectSpikeSilenceCmd (canonical reject-spike mute command).
# Never prints secrets.
#
# When the API is down, set META_SILENCE_FALLBACK=1 to print the shared constant
# from packages/shared (kept in lockstep by smoke-apps).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
API_URL="${API_URL:-http://localhost:3001}"
SHARED_CONST="$ROOT/packages/shared/src/constants/index.ts"

fallback_cmd() {
  python3 - "$SHARED_CONST" <<'PY'
import re, sys
path = sys.argv[1]
text = open(path, encoding="utf-8").read()
m = re.search(
    r'REJECT_SPIKE_SILENCE_CMD\s*=\s*\n?\s*"([^"]+)"',
    text,
)
if not m:
    sys.exit(2)
print(m.group(1))
PY
}

meta="$(curl -sf "$API_URL/meta")" || {
  if [[ "${META_SILENCE_FALLBACK:-}" == "1" ]]; then
    echo "GET $API_URL/meta failed — using shared REJECT_SPIKE_SILENCE_CMD fallback" >&2
    fallback_cmd || {
      echo "shared REJECT_SPIKE_SILENCE_CMD missing at $SHARED_CONST" >&2
      exit 1
    }
    exit 0
  fi
  echo "GET $API_URL/meta failed — is the API up? (or META_SILENCE_FALLBACK=1)" >&2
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
  if [[ "${META_SILENCE_FALLBACK:-}" == "1" ]]; then
    echo "GET $API_URL/meta missing rejectSpikeSilenceCmd — using shared fallback" >&2
    fallback_cmd || {
      echo "shared REJECT_SPIKE_SILENCE_CMD missing at $SHARED_CONST" >&2
      exit 1
    }
    exit 0
  fi
  echo "GET $API_URL/meta missing rejectSpikeSilenceCmd" >&2
  exit 1
}

printf '%s\n' "$cmd"
