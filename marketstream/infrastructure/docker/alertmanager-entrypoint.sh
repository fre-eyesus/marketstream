#!/bin/sh
# Select null / Slack / generic-webhook Alertmanager config from env.
# Priority: ALERTMANAGER_SLACK_API_URL > ALERTMANAGER_WEBHOOK_URL > null.
set -eu

NULL_CFG="${ALERTMANAGER_NULL_CFG:-/config/alertmanager-null.yml}"
WEBHOOK_TPL="${ALERTMANAGER_WEBHOOK_TPL:-/config/alertmanager-webhook.yml.tpl}"
SLACK_TPL="${ALERTMANAGER_SLACK_TPL:-/config/alertmanager-slack.yml.tpl}"
OUT="${ALERTMANAGER_RUNTIME_CFG:-/tmp/alertmanager.yml}"

escape_sed() {
  printf '%s' "$1" | sed 's/[&|\\]/\\&/g'
}

if [ -n "${ALERTMANAGER_SLACK_API_URL:-}" ]; then
  channel="${ALERTMANAGER_SLACK_CHANNEL:-#marketstream-alerts}"
  username="${ALERTMANAGER_SLACK_USERNAME:-MarketStream}"
  sed \
    -e "s|__ALERTMANAGER_SLACK_API_URL__|$(escape_sed "$ALERTMANAGER_SLACK_API_URL")|g" \
    -e "s|__ALERTMANAGER_SLACK_CHANNEL__|$(escape_sed "$channel")|g" \
    -e "s|__ALERTMANAGER_SLACK_USERNAME__|$(escape_sed "$username")|g" \
    "$SLACK_TPL" > "$OUT"
  echo "alertmanager: slack_configs → channel=${channel} user=${username}" >&2
elif [ -n "${ALERTMANAGER_WEBHOOK_URL:-}" ]; then
  sed "s|__ALERTMANAGER_WEBHOOK_URL__|$(escape_sed "$ALERTMANAGER_WEBHOOK_URL")|g" \
    "$WEBHOOK_TPL" > "$OUT"
  echo "alertmanager: webhook receiver → ${ALERTMANAGER_WEBHOOK_URL}" >&2
else
  cp "$NULL_CFG" "$OUT"
  echo "alertmanager: null receiver (set ALERTMANAGER_SLACK_API_URL or ALERTMANAGER_WEBHOOK_URL to page out)" >&2
fi

exec /bin/alertmanager --config.file="$OUT" --storage.path=/alertmanager "$@"
