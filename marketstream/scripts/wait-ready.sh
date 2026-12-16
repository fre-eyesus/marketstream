#!/usr/bin/env bash
set -euo pipefail

URL="${1:-http://localhost:3001/platform/ready}"
TIMEOUT_SEC="${2:-60}"
started=$(date +%s)

while true; do
  now=$(date +%s)
  if (( now - started >= TIMEOUT_SEC )); then
    echo "timed out waiting for $URL" >&2
    exit 1
  fi
  if body=$(curl -sf "$URL" 2>/dev/null); then
    if echo "$body" | grep -q '"ok":true'; then
      echo "$body"
      exit 0
    fi
  fi
  sleep 1
done
