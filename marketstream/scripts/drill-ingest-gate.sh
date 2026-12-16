#!/usr/bin/env bash
# Live INGESTION_API_KEY drill with a disposable shell-only key.
# Never prints the key. Never writes secrets to git / .env files.
# Requires Compose apps profile with ingestion (+ simulator) images already built.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

INGESTION_URL="${INGESTION_URL:-http://localhost:3003}"
KEEP_GATE="${DRILL_KEEP_GATE:-0}"
SKIP_SIMULATOR="${DRILL_SKIP_SIMULATOR:-0}"

if [[ -z "${INGESTION_API_KEY:-}" ]]; then
  INGESTION_API_KEY="drill-$(openssl rand -hex 8)"
  export INGESTION_API_KEY
  echo "generated disposable INGESTION_API_KEY in this shell (not printed)"
else
  echo "using existing INGESTION_API_KEY from environment (not printed)"
fi

RECREATE_SERVICES=(ingestion)
if [[ "$SKIP_SIMULATOR" != "1" ]]; then
  RECREATE_SERVICES+=(simulator)
fi

echo "== recreate ${RECREATE_SERVICES[*]} with gate on =="
docker compose --profile apps up -d --force-recreate --no-deps --no-build \
  "${RECREATE_SERVICES[@]}"

echo "== wait for ingestion /health =="
deadline=$((SECONDS + 60))
until curl -sf "$INGESTION_URL/health" >/dev/null 2>&1; do
  if (( SECONDS >= deadline )); then
    echo "ingestion did not become healthy at $INGESTION_URL" >&2
    exit 1
  fi
  sleep 1
done

# Confirm gate flipped on without echoing the key.
HEALTH="$(curl -sf "$INGESTION_URL/health")"
GATE_ON="$(
  printf '%s' "$HEALTH" | python3 -c 'import json,sys; print("1" if json.load(sys.stdin).get("apiKeyGate") else "0")'
)"
if [[ "$GATE_ON" != "1" ]]; then
  echo "expected apiKeyGate=true after recreate; got: $HEALTH" >&2
  exit 1
fi
echo "ingestion apiKeyGate=true"

echo "== smoke:ingest-gate (gate-on path) =="
bash "$ROOT/scripts/smoke-ingest-gate.sh"

if [[ "$KEEP_GATE" == "1" ]]; then
  echo "DRILL_KEEP_GATE=1 — leaving gate on; unset INGESTION_API_KEY and recreate to tear down"
  echo "drill-ingest-gate ok (gate left on)"
  exit 0
fi

echo "== tear down gate (empty key) =="
unset INGESTION_API_KEY
docker compose --profile apps up -d --force-recreate --no-deps --no-build \
  "${RECREATE_SERVICES[@]}"

deadline=$((SECONDS + 60))
until curl -sf "$INGESTION_URL/health" >/dev/null 2>&1; do
  if (( SECONDS >= deadline )); then
    echo "ingestion did not recover after tear-down recreate" >&2
    exit 1
  fi
  sleep 1
done
HEALTH="$(curl -sf "$INGESTION_URL/health")"
GATE_OFF="$(
  printf '%s' "$HEALTH" | python3 -c 'import json,sys; print("1" if json.load(sys.stdin).get("apiKeyGate") else "0")'
)"
if [[ "$GATE_OFF" != "0" ]]; then
  echo "expected apiKeyGate=false after tear-down; got: $HEALTH" >&2
  exit 1
fi
echo "ingestion apiKeyGate=false (gate off)"
echo "drill-ingest-gate ok (gate-on probed + torn down)"
