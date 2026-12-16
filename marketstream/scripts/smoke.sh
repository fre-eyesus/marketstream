#!/usr/bin/env bash
set -euo pipefail

API_URL="${API_URL:-http://localhost:3001}"
INGESTION_URL="${INGESTION_URL:-http://localhost:3003}"
WS_HTTP_URL="${WS_HTTP_URL:-http://localhost:3002}"
WS_URL="${WS_URL:-ws://localhost:3002}"

echo "== meta =="
META=$(curl -sf "$API_URL/meta")
echo "$META" | tee /dev/stderr | grep -q '"name":"marketstream"'
echo "$META" | grep -q '"platformReadyColdStartGraceSec"'
echo "$META" | grep -qE '"platformReadyColdStartRemainingSec":[0-9]+'
echo "cold-start remaining present"
echo "$META" | grep -q '"rejectSpikeSilenceCmd"'
echo "$META" | grep -q 'am:silence create'
echo "rejectSpikeSilenceCmd present"
echo "$META" | grep -qE '"authMaxSessionsPerUser":[0-9]+'
echo "authMaxSessionsPerUser present"
echo "$META" | grep -q 'X-Request-Id'
# Optional Prometheus enrichment (Compose sets PROMETHEUS_URL).
if echo "$META" | grep -q '"prometheusUrlConfigured":true'; then
  if echo "$META" | grep -q '"ingestRejectsByReason"'; then
    echo "$META" | grep -q '"ingestRejectsSource":"prometheus"'
    echo "meta ingestRejectsByReason present (prometheus)"
  else
    echo "prometheusUrlConfigured but ingestRejectsByReason absent (scrape miss — ok if Prom cold)" >&2
  fi
else
  echo "prometheusUrlConfigured=false — skipped meta ingest reject check"
fi

echo "== request id =="
RID="smoke-$(date +%s)"
HDR=$(curl -sD - -o /dev/null -H "X-Request-Id: $RID" "$API_URL/health")
echo "$HDR" | grep -qi "^X-Request-Id: *$RID"
ERR_BODY=$(curl -s -X POST "$API_URL/auth/login" \
  -H "content-type: application/json" \
  -H "X-Request-Id: ${RID}-err" \
  -d '{"email":"missing@marketstream.local"}')
echo "$ERR_BODY" | tee /dev/stderr | grep -q "\"requestId\":\"${RID}-err\""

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
READY_BODY=$(curl -s "$API_URL/platform/ready" || true)
echo "$READY_BODY" | tee /dev/stderr || true
if [[ -n "$READY_BODY" ]]; then
  echo "$READY_BODY" | grep -qE '"coldStartRemainingSec":[0-9]+'
  echo "platform coldStartRemainingSec present"
fi
echo

echo "== openapi stub =="
curl -sf "$API_URL/openapi.yaml" | tee /dev/stderr | grep -q 'Access-Control-Expose-Headers'

echo "== login =="
MAX_SESSIONS=$(python3 -c 'import sys,json; print(json.load(sys.stdin).get("authMaxSessionsPerUser", 8))' <<<"$META")
LOGIN=$(curl -sf -X POST "$API_URL/auth/login" \
  -H 'content-type: application/json' \
  -d '{"email":"demo@marketstream.local"}')
TOKEN=$(python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])' <<<"$LOGIN")
EXPIRES=$(python3 -c 'import sys,json; print(json.load(sys.stdin)["expiresIn"])' <<<"$LOGIN")
ACTIVE=$(python3 -c 'import sys,json; print(json.load(sys.stdin).get("activeSessions", 0))' <<<"$LOGIN")
test -n "$TOKEN"
test "$EXPIRES" -gt 0
test "$ACTIVE" -ge 1
test "$ACTIVE" -le "$MAX_SESSIONS"

echo "== auth/me =="
ME=$(curl -sf "$API_URL/auth/me" -H "Authorization: Bearer $TOKEN")
echo "$ME" | tee /dev/stderr | grep -q '"expiresIn"'
echo "$ME" | grep -qE '"activeSessions":[0-9]+'

echo "== auth logout (hygiene) =="
# Drop the smoke token so repeated runs do not pile demo sessions until the cap.
curl -sf -X POST "$API_URL/auth/logout" -H "Authorization: Bearer $TOKEN" \
  | tee /dev/stderr | grep -q '"ok":true'

echo "== instruments =="
curl -sf "$API_URL/instruments" | tee /dev/stderr | grep -q 'symbol'

echo "== ingest tick =="
NOW=$(date -u +"%Y-%m-%dT%H:%M:%S.000Z")
curl -sf -X POST "$INGESTION_URL/ticks" \
  -H 'content-type: application/json' \
  -d "{\"type\":\"tick\",\"symbol\":\"AAPL\",\"price\":190.12,\"volume\":3,\"ts\":\"$NOW\",\"source\":\"smoke\"}" \
  | tee /dev/stderr | grep -q '"accepted":true'

echo "== last tick (best-effort wait) =="
ok=0
for _ in $(seq 1 20); do
  if curl -sf "$API_URL/ticks/last/AAPL" >/dev/null 2>&1; then
    ok=1
    break
  fi
  sleep 0.25
done
if (( ok == 1 )); then
  curl -sf "$API_URL/ticks/last/AAPL" | tee /dev/stderr | grep -q '"symbol":"AAPL"'
else
  echo "last tick not yet visible (processor may be down) — continuing" >&2
fi

echo "== websocket app ping =="
node --input-type=module -e "
const wsUrl = process.env.WS_URL || '$WS_URL';
const socket = new WebSocket(wsUrl);
const timer = setTimeout(() => { console.error('ws ping timeout'); process.exit(1); }, 5000);
socket.addEventListener('open', () => {
  socket.send(JSON.stringify({ action: 'ping' }));
});
socket.addEventListener('message', (ev) => {
  try {
    const msg = JSON.parse(String(ev.data));
    if (msg?.channel === 'system' && msg?.data?.message === 'pong') {
      clearTimeout(timer);
      socket.close();
      process.exit(0);
    }
  } catch {}
});
socket.addEventListener('error', () => {
  clearTimeout(timer);
  console.error('ws connect failed');
  process.exit(1);
});
"

echo "smoke ok"
