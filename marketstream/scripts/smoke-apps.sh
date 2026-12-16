#!/usr/bin/env bash
# Validate compose --profile apps without rebuilding images, then smoke
# live endpoints when they are already up.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

API_URL="${API_URL:-http://localhost:3001}"
REQUIRE_UP="${SMOKE_APPS_REQUIRE_UP:-0}"

echo "== compose apps profile config =="
# Parse/resolve the apps profile; fails fast on YAML/compose errors without building.
mapfile -t SERVICES < <(docker compose --profile apps config --services | sort)
expected=(
  alert-worker
  api
  bootstrap
  ingestion
  postgres
  processor
  prometheus
  redis
  redpanda
  simulator
  web
  websocket
)
missing=0
for name in "${expected[@]}"; do
  if ! printf '%s\n' "${SERVICES[@]}" | grep -qx "$name"; then
    echo "missing compose service: $name" >&2
    missing=1
  fi
done
if (( missing != 0 )); then
  exit 1
fi
echo "compose services ok (${#SERVICES[@]})"

echo "== alert runbook anchors =="
ALERTS="$ROOT/infrastructure/prometheus/alerts.yml"
RUNBOOK="$ROOT/docs/ops-runbook.md"
mapfile -t RUNBOOK_URLS < <(
  grep -E '^\s+runbook_url:' "$ALERTS" \
    | sed -E 's/.*docs\/ops-runbook\.md#//; s/["'\'']//g' \
    | sort -u
)
if ((${#RUNBOOK_URLS[@]} == 0)); then
  echo "no runbook_url annotations in alerts.yml" >&2
  exit 1
fi
# Headings are ### AlertName; GitHub-style anchors lower-case the name.
mapfile -t HEADING_SLUGS < <(
  grep -E '^### ' "$RUNBOOK" \
    | sed 's/^### //' \
    | tr '[:upper:]' '[:lower:]' \
    | tr -cd 'a-z0-9\n'
)
for anchor in "${RUNBOOK_URLS[@]}"; do
  found=0
  for slug in "${HEADING_SLUGS[@]}"; do
    if [[ "$slug" == "$anchor" ]]; then
      found=1
      break
    fi
  done
  if (( found != 1 )); then
    echo "missing ops-runbook heading for alert anchor: #$anchor" >&2
    exit 1
  fi
  echo "anchor ok: #$anchor"
done

echo "== optional live endpoints =="
if curl -sf "$API_URL/health" >/dev/null 2>&1; then
  echo "API reachable at $API_URL — running smoke"
  bash "$ROOT/scripts/smoke.sh"
  echo "== platform ready (strict) =="
  curl -sf "$API_URL/platform/ready" | tee /dev/stderr | grep -q '"ok":true'
  echo "smoke-apps ok (config + live)"
  exit 0
fi

if [[ "$REQUIRE_UP" == "1" ]]; then
  echo "API not reachable at $API_URL (set SMOKE_APPS_REQUIRE_UP=0 to config-only)" >&2
  exit 1
fi

echo "API not up — skipped live smoke (config-only ok; SMOKE_APPS_REQUIRE_UP unset)"
echo "smoke-apps ok (config)"
