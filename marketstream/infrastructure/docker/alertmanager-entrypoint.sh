#!/bin/sh
# Select null vs webhook Alertmanager config from ALERTMANAGER_WEBHOOK_URL.
set -eu

NULL_CFG="${ALERTMANAGER_NULL_CFG:-/config/alertmanager-null.yml}"
WEBHOOK_TPL="${ALERTMANAGER_WEBHOOK_TPL:-/config/alertmanager-webhook.yml.tpl}"
OUT="${ALERTMANAGER_RUNTIME_CFG:-/tmp/alertmanager.yml}"

if [ -n "${ALERTMANAGER_WEBHOOK_URL:-}" ]; then
  # Escape sed replacement delimiters in the URL.
  escaped=$(printf '%s' "$ALERTMANAGER_WEBHOOK_URL" | sed 's/[&|\\]/\\&/g')
  sed "s|__ALERTMANAGER_WEBHOOK_URL__|${escaped}|g" "$WEBHOOK_TPL" > "$OUT"
  echo "alertmanager: webhook receiver → ${ALERTMANAGER_WEBHOOK_URL}" >&2
else
  cp "$NULL_CFG" "$OUT"
  echo "alertmanager: null receiver (set ALERTMANAGER_WEBHOOK_URL to page out)" >&2
fi

exec /bin/alertmanager --config.file="$OUT" --storage.path=/alertmanager "$@"
