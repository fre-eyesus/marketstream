#!/usr/bin/env bash
# Create then expire a short-lived Alertmanager silence (local / nightly drills).
# Requires Alertmanager reachable at ALERTMANAGER_URL (default http://localhost:9093).
# No Slack secrets — HTTP API only.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AM_URL="${ALERTMANAGER_URL:-http://localhost:9093}"
DURATION="${DRILL_SILENCE_DURATION:-5m}"
COMMENT="${DRILL_SILENCE_COMMENT:-drill-am-silence create-expire}"
AM_SILENCE="$ROOT/scripts/am-silence.sh"
WAIT_SEC="${DRILL_AM_WAIT_SEC:-60}"

if [[ ! -x "$AM_SILENCE" ]]; then
  echo "am-silence helper missing or not executable: $AM_SILENCE" >&2
  exit 1
fi

echo "== wait for Alertmanager at $AM_URL =="
deadline=$((SECONDS + WAIT_SEC))
while (( SECONDS < deadline )); do
  if curl -sf "$AM_URL/-/healthy" >/dev/null 2>&1; then
    echo "alertmanager healthy"
    break
  fi
  sleep 1
done
if ! curl -sf "$AM_URL/-/healthy" >/dev/null 2>&1; then
  echo "Alertmanager not healthy at $AM_URL within ${WAIT_SEC}s" >&2
  exit 1
fi

echo "== create silence (${DURATION}) =="
silence_out="$(
  AM_URL="$AM_URL" bash "$AM_SILENCE" create \
    --alertname MarketStreamIngestionRejectSpike \
    --duration "$DURATION" \
    --comment "$COMMENT" 2>&1
)" || {
  echo "am:silence create failed: $silence_out" >&2
  exit 1
}
echo "$silence_out"

sid="$(
  printf '%s' "$silence_out" | sed -n 's/.*silence created: \([a-f0-9-]*\).*/\1/p' | head -1
)"
if [[ -z "$sid" ]]; then
  echo "am:silence create did not report silence id: $silence_out" >&2
  exit 1
fi

echo "== expire silence $sid =="
AM_URL="$AM_URL" bash "$AM_SILENCE" expire "$sid"
echo "drill-am-silence create→expire ok"
