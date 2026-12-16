#!/usr/bin/env bash
# Static + optional live checks for INGESTION_API_KEY / IP allowlist gates.
# Never prints secret values. Does not require a committed key.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

INGESTION_URL="${INGESTION_URL:-http://localhost:3003}"
ENV_EX="$ROOT/.env.example"
API_MD="$ROOT/docs/api.md"
SEC_MD="$(cd "$ROOT/.." && pwd)/SECURITY.md"
SMOKE="$ROOT/scripts/smoke.sh"
OPENAPI="$ROOT/docs/openapi.yaml"

echo "== ingest gate docs / hygiene (static) =="
for f in "$ENV_EX" "$API_MD" "$SMOKE" "$OPENAPI"; do
  if [[ ! -f "$f" ]]; then
    echo "missing $f" >&2
    exit 1
  fi
done
if ! grep -q 'INGESTION_API_KEY' "$ENV_EX"; then
  echo ".env.example missing INGESTION_API_KEY comment" >&2
  exit 1
fi
if grep -E '^[A-Z0-9_]*(API_KEY|TOKEN|SECRET|PASSWORD)=' "$ENV_EX" | grep -vE '=$|#|marketstream|admin' >/dev/null 2>&1; then
  # Soft check: fail only if a non-empty secret-looking assignment appears.
  if grep -E '^(INGESTION_API_KEY|ALERTMANAGER_SLACK_API_URL|ALERTMANAGER_WEBHOOK_URL)=.+' "$ENV_EX" >/dev/null; then
    echo ".env.example must not set real ingest/Slack secrets" >&2
    exit 1
  fi
fi
if ! grep -q 'INGESTION_API_KEY' "$API_MD"; then
  echo "docs/api.md missing INGESTION_API_KEY mention" >&2
  exit 1
fi
if [[ -f "$SEC_MD" ]] && ! grep -q 'INGESTION_API_KEY' "$SEC_MD"; then
  echo "SECURITY.md missing INGESTION_API_KEY hygiene note" >&2
  exit 1
fi
if [[ -f "$SEC_MD" ]]; then
  if ! grep -q 'SMOKE_REQUIRE_AM_WEBHOOK' "$SEC_MD"; then
    echo "SECURITY.md should document staging Slack drill via SMOKE_REQUIRE_AM_WEBHOOK" >&2
    exit 1
  fi
  if ! grep -qi 'staging Slack' "$SEC_MD" && ! grep -qi 'staging-only' "$SEC_MD"; then
    echo "SECURITY.md should keep staging Slack webhook drills out of git" >&2
    exit 1
  fi
fi
# Placeholders like XXX/YYY/ZZZ or … are fine; reject long real-looking path tokens.
if grep -hE 'hooks\.slack\.com/services/' "$ENV_EX" "$SEC_MD" 2>/dev/null \
  | grep -vE 'XXX|YYY|ZZZ|\.\.\.|…' \
  | grep -qE 'services/[A-Za-z0-9_-]{8,}'; then
  echo "committed files must not contain real Slack webhook path segments" >&2
  exit 1
fi
if ! grep -q 'X-API-Key' "$OPENAPI"; then
  echo "openapi.yaml missing X-API-Key for /ticks" >&2
  exit 1
fi
echo "static gate docs ok (no secrets committed)"

echo "== optional live gate probe =="
if ! curl -sf "$INGESTION_URL/health" >/dev/null 2>&1; then
  echo "ingestion not up at $INGESTION_URL — skipped live gate probe"
  echo "smoke-ingest-gate ok (static)"
  exit 0
fi

HEALTH="$(curl -sf "$INGESTION_URL/health")"
echo "$HEALTH" | grep -q '"ok":true'
GATE_ON="$(
  printf '%s' "$HEALTH" | python3 -c 'import json,sys; print("1" if json.load(sys.stdin).get("apiKeyGate") else "0")'
)"

NOW="$(date -u +"%Y-%m-%dT%H:%M:%S.000Z")"
BODY="{\"type\":\"tick\",\"symbol\":\"AAPL\",\"price\":190.12,\"volume\":1,\"ts\":\"$NOW\",\"source\":\"smoke-ingest-gate\"}"

if [[ "$GATE_ON" == "0" ]]; then
  # Gate off: POST without key must still accept (MVP default).
  curl -sf -X POST "$INGESTION_URL/ticks" \
    -H 'content-type: application/json' \
    -d "$BODY" | grep -q '"accepted":true'
  echo "live: apiKeyGate=false, unauthenticated POST accepted"
  if [[ -n "${INGESTION_API_KEY:-}" ]]; then
    echo "note: INGESTION_API_KEY is set in this shell but ingestion process has gate off — recreate ingestion to enable" >&2
  fi
  echo "smoke-ingest-gate ok (static + live gate-off)"
  exit 0
fi

# Gate on: missing key → 401; correct key → 202. Never echo the key.
code_missing="$(
  curl -s -o /tmp/ms-ingest-gate-body -w '%{http_code}' -X POST "$INGESTION_URL/ticks" \
    -H 'content-type: application/json' \
    -d "$BODY"
)"
if [[ "$code_missing" != "401" ]]; then
  echo "expected 401 without API key when gate on, got $code_missing" >&2
  cat /tmp/ms-ingest-gate-body >&2 || true
  exit 1
fi
echo "live: missing key → 401"

if [[ -z "${INGESTION_API_KEY:-}" ]]; then
  echo "apiKeyGate=true but INGESTION_API_KEY unset in this shell — cannot probe happy path"
  echo "export a disposable key matching the running ingestion process, then re-run"
  echo "smoke-ingest-gate ok (static + live 401)"
  exit 0
fi

code_ok="$(
  curl -s -o /tmp/ms-ingest-gate-body -w '%{http_code}' -X POST "$INGESTION_URL/ticks" \
    -H 'content-type: application/json' \
    -H "X-API-Key: ${INGESTION_API_KEY}" \
    -d "$BODY"
)"
if [[ "$code_ok" != "202" ]]; then
  echo "expected 202 with X-API-Key when gate on, got $code_ok" >&2
  cat /tmp/ms-ingest-gate-body >&2 || true
  exit 1
fi
grep -q '"accepted":true' /tmp/ms-ingest-gate-body
echo "live: X-API-Key → 202 (secret not printed)"
echo "smoke-ingest-gate ok (static + live gate-on)"
