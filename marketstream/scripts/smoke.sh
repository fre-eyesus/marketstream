#!/usr/bin/env bash
set -euo pipefail

API_URL="${API_URL:-http://localhost:3001}"
INGESTION_URL="${INGESTION_URL:-http://localhost:3003}"
WS_HTTP_URL="${WS_HTTP_URL:-http://localhost:3002}"

echo "== meta =="
curl -sf "$API_URL/meta" | tee /dev/stderr | grep -q '"name":"marketstream"'

echo "== health =="
curl -sf "$API_URL/health" | tee /dev/stderr | grep -q '"ok":true'
curl -sf "$INGESTION_URL/health" | tee /dev/stderr | grep -q '"ok":true'
curl -sf "$WS_HTTP_URL/health" | tee /dev/stderr | grep -q '"ok":true'

echo "== ready =="
curl -sf "$API_URL/ready" | tee /dev/stderr | grep -q '"ok":true' || {
  echo "API /ready not ok (deps may still be warming)" >&2
  exit 1
}

echo "== platform ready (informational) =="
curl -s "$API_URL/platform/ready" || true
echo

echo "== login =="
TOKEN=$(curl -sf -X POST "$API_URL/auth/login" \
  -H 'content-type: application/json' \
  -d '{"email":"demo@marketstream.local"}' | python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])')
test -n "$TOKEN"

echo "== instruments =="
curl -sf "$API_URL/instruments" | tee /dev/stderr | grep -q 'symbol'

echo "== ingest tick =="
NOW=$(date -u +"%Y-%m-%dT%H:%M:%S.000Z")
curl -sf -X POST "$INGESTION_URL/ticks" \
  -H 'content-type: application/json' \
  -d "{\"type\":\"tick\",\"symbol\":\"AAPL\",\"price\":190.12,\"volume\":3,\"ts\":\"$NOW\",\"source\":\"smoke\"}" \
  | tee /dev/stderr | grep -q '"accepted":true'

echo "smoke ok"
