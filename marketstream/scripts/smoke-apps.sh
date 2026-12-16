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
  alertmanager
  api
  blackbox
  bootstrap
  grafana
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

echo "== compose :local image pins =="
# apps:up:nobuild relies on stable image names; project_* tags rebuild by accident.
cfg_images="$(docker compose --profile apps config | awk '/^  [a-z0-9-]+:$/{svc=$1; sub(/:$/,"",svc)} /image:/{print svc, $2}')"
for svc in api ingestion processor websocket alert-worker web bootstrap simulator; do
  line="$(printf '%s\n' "$cfg_images" | awk -v s="$svc" '$1==s {print; exit}')"
  if [[ -z "$line" ]]; then
    echo "missing image for compose service: $svc" >&2
    exit 1
  fi
  if ! printf '%s\n' "$line" | grep -qE ':local$'; then
    echo "expected $svc image …:local, got: $line" >&2
    exit 1
  fi
  echo "image pin ok: $line"
done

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

PROM_URL="${PROM_URL:-http://localhost:9090}"
AM_URL="${AM_URL:-http://localhost:9093}"

echo "== Prometheus retention + remote-write example =="
PROM_COMPOSE="$(docker compose config 2>/dev/null || true)"
if [[ -n "$PROM_COMPOSE" ]]; then
  if ! printf '%s' "$PROM_COMPOSE" | grep -q 'storage.tsdb.retention.time'; then
    echo "prometheus compose missing retention.time flag" >&2
    exit 1
  fi
  if ! printf '%s' "$PROM_COMPOSE" | grep -q 'storage.tsdb.retention.size'; then
    echo "prometheus compose missing retention.size flag" >&2
    exit 1
  fi
  echo "prometheus retention flags present"
fi
RW_EX="$ROOT/infrastructure/prometheus/remote-write.example.yml"
if [[ ! -f "$RW_EX" ]] || ! grep -q 'remote_write:' "$RW_EX"; then
  echo "missing remote-write example at $RW_EX" >&2
  exit 1
fi
echo "remote-write example ok"
RW_ENTRY="$ROOT/infrastructure/docker/prometheus-entrypoint.sh"
RW_LOCAL="$ROOT/infrastructure/prometheus/remote-write.local.yml"
if [[ ! -x "$RW_ENTRY" ]] || ! grep -q 'remote_write' "$RW_ENTRY"; then
  echo "prometheus remote_write entrypoint missing or incomplete: $RW_ENTRY" >&2
  exit 1
fi
if [[ ! -f "$RW_LOCAL" ]]; then
  echo "missing remote-write.local.yml stub at $RW_LOCAL" >&2
  exit 1
fi
if [[ -n "$PROM_COMPOSE" ]] && ! printf '%s' "$PROM_COMPOSE" | grep -q 'remote-write.local.yml'; then
  echo "prometheus compose missing remote-write overlay mount" >&2
  exit 1
fi
RW_OVERLAY="$ROOT/infrastructure/prometheus/remote-write.overlay.compose.example.yml"
if [[ ! -f "$RW_OVERLAY" ]] || ! grep -q 'PROMETHEUS_REMOTE_WRITE_FILE' "$RW_OVERLAY"; then
  echo "missing remote-write compose overlay example at $RW_OVERLAY" >&2
  exit 1
fi
echo "remote-write overlay entrypoint + stub + compose example ok"

echo "== Grafana platform SLI dashboard =="
GF_DASH="$ROOT/infrastructure/grafana/dashboards/platform-sli.json"
GF_DS="$ROOT/infrastructure/grafana/provisioning/datasources/datasource.yml"
if [[ ! -f "$GF_DASH" ]] || ! grep -q 'marketstream:platform_ready:ratio' "$GF_DASH"; then
  echo "missing Grafana panel for marketstream:platform_ready:ratio in $GF_DASH" >&2
  exit 1
fi
if ! grep -q 'marketstream:platform_ready_probe:latency_seconds' "$GF_DASH"; then
  echo "missing Grafana panel for blackbox latency in $GF_DASH" >&2
  exit 1
fi
if ! grep -q 'marketstream:websocket_disconnects:rate5m' "$GF_DASH"; then
  echo "missing Grafana panel for WS disconnects in $GF_DASH" >&2
  exit 1
fi
if ! grep -q 'marketstream:ingestion_rejects:rate5m' "$GF_DASH"; then
  echo "missing Grafana panel for ingestion rejects in $GF_DASH" >&2
  exit 1
fi
if [[ ! -f "$GF_DS" ]] || ! grep -q 'prometheus:9090' "$GF_DS"; then
  echo "missing Grafana Prometheus datasource provisioning" >&2
  exit 1
fi
echo "grafana platform SLI dashboard + datasource ok"

echo "== dashboard observability deep-links =="
WEB_DASH="$ROOT/apps/web/src/components/MarketDashboard.tsx"
WEB_PAGE="$ROOT/apps/web/src/app/page.tsx"
ENV_EX="$ROOT/.env.example"
for f in "$WEB_DASH" "$WEB_PAGE" "$ENV_EX"; do
  if [[ ! -f "$f" ]]; then
    echo "missing $f" >&2
    exit 1
  fi
done
if ! grep -q 'grafanaSliUrl\|marketstream-platform-sli' "$WEB_DASH"; then
  echo "MarketDashboard missing Grafana Platform SLI deep-link" >&2
  exit 1
fi
if ! grep -q 'alertmanagerSilencesUrl\|/#/silences' "$WEB_DASH"; then
  echo "MarketDashboard missing Alertmanager silences deep-link" >&2
  exit 1
fi
if ! grep -q 'prometheusAlertsUrl\|/alerts' "$WEB_DASH"; then
  echo "MarketDashboard missing Prometheus alerts deep-link" >&2
  exit 1
fi
if ! grep -q 'NEXT_PUBLIC_GRAFANA_URL' "$WEB_PAGE" || ! grep -q 'NEXT_PUBLIC_ALERTMANAGER_URL' "$WEB_PAGE"; then
  echo "web page missing NEXT_PUBLIC_GRAFANA_URL / NEXT_PUBLIC_ALERTMANAGER_URL wiring" >&2
  exit 1
fi
if ! grep -q 'NEXT_PUBLIC_PROMETHEUS_URL' "$WEB_PAGE"; then
  echo "web page missing NEXT_PUBLIC_PROMETHEUS_URL wiring" >&2
  exit 1
fi
if ! grep -q 'NEXT_PUBLIC_GRAFANA_URL' "$ENV_EX" || ! grep -q 'NEXT_PUBLIC_ALERTMANAGER_URL' "$ENV_EX"; then
  echo ".env.example missing dashboard Grafana/Alertmanager URL comments" >&2
  exit 1
fi
WEB_DOCKERFILE="$ROOT/apps/web/Dockerfile"
if [[ ! -f "$WEB_DOCKERFILE" ]] || ! grep -q 'ARG NEXT_PUBLIC_INGESTION_URL' "$WEB_DOCKERFILE"; then
  echo "web Dockerfile missing NEXT_PUBLIC_INGESTION_URL build arg" >&2
  exit 1
fi
if ! grep -q 'ARG NEXT_PUBLIC_GRAFANA_URL' "$WEB_DOCKERFILE" || ! grep -q 'ARG NEXT_PUBLIC_ALERTMANAGER_URL' "$WEB_DOCKERFILE"; then
  echo "web Dockerfile missing Grafana/Alertmanager build args" >&2
  exit 1
fi
echo "dashboard Grafana + Alertmanager deep-links ok"

echo "== host-process PROMETHEUS_URL docs =="
README="$ROOT/README.md"
if ! grep -q 'PROMETHEUS_URL=http://localhost:9090' "$ENV_EX"; then
  echo ".env.example missing host-process PROMETHEUS_URL=http://localhost:9090 snip" >&2
  exit 1
fi
if ! grep -q 'PROMETHEUS_URL=http://localhost:9090' "$README"; then
  echo "README missing host-process PROMETHEUS_URL snip" >&2
  exit 1
fi
if ! grep -qi 'host-process' "$README"; then
  echo "README should call out host-process PROMETHEUS_URL vs Compose" >&2
  exit 1
fi
echo "host-process PROMETHEUS_URL docs ok"

RR="$ROOT/infrastructure/prometheus/recording-rules.yml"
for rule in marketstream:websocket_disconnects:rate5m marketstream:ingestion_rejects:rate5m marketstream:ingestion_rejects_by_reason:rate5m; do
  if ! grep -q "$rule" "$RR"; then
    echo "missing recording rule $rule in $RR" >&2
    exit 1
  fi
done
if ! grep -q 'marketstream:ingestion_rejects_by_reason:rate5m' "$GF_DASH"; then
  echo "missing Grafana panel expr for rejects_by_reason in $GF_DASH" >&2
  exit 1
fi
echo "disconnect/reject recording rules ok"

echo "== Alertmanager webhook / slack templates =="
AM_TPL="$ROOT/infrastructure/prometheus/alertmanager-webhook.yml.tpl"
AM_SLACK_TPL="$ROOT/infrastructure/prometheus/alertmanager-slack.yml.tpl"
AM_ENTRY="$ROOT/infrastructure/docker/alertmanager-entrypoint.sh"
if [[ ! -f "$AM_TPL" ]] || ! grep -q '__ALERTMANAGER_WEBHOOK_URL__' "$AM_TPL"; then
  echo "missing webhook template placeholder in $AM_TPL" >&2
  exit 1
fi
if [[ ! -f "$AM_SLACK_TPL" ]] || ! grep -q 'slack_configs:' "$AM_SLACK_TPL"; then
  echo "missing slack_configs template in $AM_SLACK_TPL" >&2
  exit 1
fi
for ph in __ALERTMANAGER_SLACK_API_URL__ __ALERTMANAGER_SLACK_CHANNEL__ __ALERTMANAGER_SLACK_USERNAME__; do
  if ! grep -q "$ph" "$AM_SLACK_TPL"; then
    echo "missing placeholder $ph in $AM_SLACK_TPL" >&2
    exit 1
  fi
done
if [[ ! -x "$AM_ENTRY" ]]; then
  echo "alertmanager entrypoint missing or not executable: $AM_ENTRY" >&2
  exit 1
fi
if ! grep -q 'ALERTMANAGER_SLACK_API_URL' "$AM_ENTRY"; then
  echo "entrypoint missing Slack branch" >&2
  exit 1
fi
echo "webhook + slack templates + entrypoint ok"

echo "== reject-spike silence_cmd annotation =="
if ! grep -A20 'alert: MarketStreamIngestionRejectSpike' "$ALERTS" | grep -q 'silence_cmd:'; then
  echo "MarketStreamIngestionRejectSpike missing silence_cmd annotation" >&2
  exit 1
fi
if ! grep -A20 'alert: MarketStreamIngestionRejectSpike' "$ALERTS" | grep -q 'am:silence create'; then
  echo "silence_cmd should reference pnpm am:silence create" >&2
  exit 1
fi
SILENCE_CMD_FILE="$ROOT/apps/web/src/lib/silence-cmd.ts"
SHARED_CONSTANTS="$ROOT/packages/shared/src/constants/index.ts"
DASHBOARD="$ROOT/apps/web/src/components/MarketDashboard.tsx"
if [[ ! -f "$SILENCE_CMD_FILE" ]]; then
  echo "missing dashboard silence_cmd constant: $SILENCE_CMD_FILE" >&2
  exit 1
fi
if [[ ! -f "$SHARED_CONSTANTS" ]]; then
  echo "missing shared silence_cmd constant: $SHARED_CONSTANTS" >&2
  exit 1
fi
alert_silence_cmd="$(
  grep -A20 'alert: MarketStreamIngestionRejectSpike' "$ALERTS" \
    | sed -n 's/.*silence_cmd: "\(.*\)"/\1/p' | head -1
)"
dash_silence_cmd="$(
  grep -E 'pnpm am:silence create --alertname MarketStreamIngestionRejectSpike' "$SILENCE_CMD_FILE" \
    | sed -n 's/.*"\(pnpm am:silence create[^"]*\)".*/\1/p' | head -1
)"
shared_silence_cmd="$(
  grep -E 'pnpm am:silence create --alertname MarketStreamIngestionRejectSpike' "$SHARED_CONSTANTS" \
    | sed -n 's/.*"\(pnpm am:silence create[^"]*\)".*/\1/p' | head -1
)"
if [[ -z "$alert_silence_cmd" || -z "$dash_silence_cmd" || -z "$shared_silence_cmd" ]]; then
  echo "could not parse silence_cmd from alerts.yml / silence-cmd.ts / shared" >&2
  exit 1
fi
if [[ "$alert_silence_cmd" != "$dash_silence_cmd" || "$alert_silence_cmd" != "$shared_silence_cmd" ]]; then
  echo "silence_cmd mismatch across alerts.yml / web / shared" >&2
  echo "  alerts: $alert_silence_cmd" >&2
  echo "  web:    $dash_silence_cmd" >&2
  echo "  shared: $shared_silence_cmd" >&2
  exit 1
fi
if ! grep -q 'REJECT_SPIKE_SILENCE_CMD' "$DASHBOARD"; then
  echo "MarketDashboard missing REJECT_SPIKE_SILENCE_CMD import/use" >&2
  exit 1
fi
if ! grep -q 'Copy silence_cmd' "$DASHBOARD"; then
  echo "MarketDashboard missing Copy silence_cmd control" >&2
  exit 1
fi
if ! grep -q 'silenceCmdFromMeta' "$DASHBOARD" || ! grep -q 'data-silence-source' "$DASHBOARD"; then
  echo "MarketDashboard should track whether silence_cmd came from /meta" >&2
  exit 1
fi
if ! grep -q 'authTokenTtlSec' "$DASHBOARD"; then
  echo "MarketDashboard should surface authTokenTtlSec from /meta on login" >&2
  exit 1
fi
if ! grep -q 'ops-links' "$DASHBOARD" || ! grep -A60 'Observability deep links' "$DASHBOARD" | grep -q 'Copy silence_cmd'; then
  echo "MarketDashboard should expose Copy silence_cmd in ops-links (always, not only when rejects > 0)" >&2
  exit 1
fi
ADR_SILENCE="$ROOT/docs/decisions/011-reject-spike-silence-cmd.md"
if [[ ! -f "$ADR_SILENCE" ]] || ! grep -q 'rejectSpikeSilenceCmd' "$ADR_SILENCE"; then
  echo "missing ADR 011 for canonical rejectSpikeSilenceCmd" >&2
  exit 1
fi
if ! grep -q 'rejectSpikeSilenceCmd' "$ROOT/apps/api/src/app.ts"; then
  echo "API /meta missing rejectSpikeSilenceCmd" >&2
  exit 1
fi
if ! grep -q 'schemas/Meta' "$ROOT/docs/openapi.yaml" || ! grep -q 'rejectSpikeSilenceCmd:' "$ROOT/docs/openapi.yaml"; then
  echo "openapi.yaml missing Meta.rejectSpikeSilenceCmd schema" >&2
  exit 1
fi
echo "reject-spike silence_cmd ok (alert + dashboard + shared + /meta)"

echo "== Alertmanager silence helper =="
AM_SILENCE="$ROOT/scripts/am-silence.sh"
DRILL_AM_SILENCE="$ROOT/scripts/drill-am-silence.sh"
if [[ ! -x "$AM_SILENCE" ]]; then
  echo "am-silence helper missing or not executable: $AM_SILENCE" >&2
  exit 1
fi
if ! grep -q 'api/v2/silences' "$AM_SILENCE"; then
  echo "am-silence helper missing silences API usage" >&2
  exit 1
fi
if ! grep -q 'am:silence' "$ROOT/package.json"; then
  echo "package.json missing am:silence script" >&2
  exit 1
fi
if [[ ! -x "$DRILL_AM_SILENCE" ]]; then
  echo "drill-am-silence missing or not executable: $DRILL_AM_SILENCE" >&2
  exit 1
fi
if ! grep -q 'drill:am-silence' "$ROOT/package.json"; then
  echo "package.json missing drill:am-silence script" >&2
  exit 1
fi
META_SILENCE_CMD="$ROOT/scripts/meta-silence-cmd.sh"
if [[ ! -x "$META_SILENCE_CMD" ]]; then
  echo "meta-silence-cmd helper missing or not executable: $META_SILENCE_CMD" >&2
  exit 1
fi
if ! grep -q 'meta:silence-cmd' "$ROOT/package.json"; then
  echo "package.json missing meta:silence-cmd script" >&2
  exit 1
fi
if ! grep -q '^meta-silence-cmd:' "$ROOT/Makefile"; then
  echo "Makefile missing meta-silence-cmd target" >&2
  exit 1
fi
if ! grep -q 'rejectSpikeSilenceCmd' "$META_SILENCE_CMD"; then
  echo "meta-silence-cmd should read rejectSpikeSilenceCmd from /meta" >&2
  exit 1
fi
if ! grep -q 'META_SILENCE_FALLBACK' "$META_SILENCE_CMD"; then
  echo "meta-silence-cmd should support META_SILENCE_FALLBACK=1 offline path" >&2
  exit 1
fi
bash -n "$META_SILENCE_CMD"
fallback_out="$(META_SILENCE_FALLBACK=1 API_URL=http://127.0.0.1:9 "$META_SILENCE_CMD" 2>/dev/null || true)"
if [[ "$fallback_out" != "$shared_silence_cmd" ]]; then
  echo "meta-silence-cmd FALLBACK should print shared REJECT_SPIKE_SILENCE_CMD" >&2
  echo "  got:      $fallback_out" >&2
  echo "  expected: $shared_silence_cmd" >&2
  exit 1
fi
if ! grep -q 'Drill silences' "$RUNBOOK"; then
  echo "ops-runbook missing Drill silences section" >&2
  exit 1
fi
echo "am-silence helper + drill + runbook ok"

echo "== obs:recreate script =="
if ! grep -q '"obs:recreate"' "$ROOT/package.json"; then
  echo "package.json missing obs:recreate script" >&2
  exit 1
fi
if ! grep -q 'force-recreate' "$ROOT/package.json"; then
  echo "obs:recreate should force-recreate prometheus/grafana/alertmanager/blackbox" >&2
  exit 1
fi
if ! grep -q 'Refresh observability config mounts' "$RUNBOOK"; then
  echo "ops-runbook missing obs:recreate section" >&2
  exit 1
fi
echo "obs:recreate script + runbook ok"

echo "== ingest gate smoke helper =="
INGEST_GATE="$ROOT/scripts/smoke-ingest-gate.sh"
if [[ ! -x "$INGEST_GATE" ]]; then
  echo "smoke-ingest-gate missing or not executable: $INGEST_GATE" >&2
  exit 1
fi
if ! grep -q 'smoke:ingest-gate' "$ROOT/package.json"; then
  echo "package.json missing smoke:ingest-gate script" >&2
  exit 1
fi
bash "$INGEST_GATE"
echo "ingest gate smoke helper ok"

echo "== ingest gate drill helper =="
DRILL_GATE="$ROOT/scripts/drill-ingest-gate.sh"
if [[ ! -x "$DRILL_GATE" ]]; then
  echo "drill-ingest-gate missing or not executable: $DRILL_GATE" >&2
  exit 1
fi
if ! grep -q 'drill:ingest-gate' "$ROOT/package.json"; then
  echo "package.json missing drill:ingest-gate script" >&2
  exit 1
fi
if ! grep -q 'openssl rand' "$DRILL_GATE"; then
  echo "drill-ingest-gate should generate a disposable key" >&2
  exit 1
fi
if ! grep -q 'DRILL_SKIP_SIMULATOR' "$DRILL_GATE"; then
  echo "drill-ingest-gate should support DRILL_SKIP_SIMULATOR for lighter CI drills" >&2
  exit 1
fi
if ! grep -q 'pnpm drill:ingest-gate' "$RUNBOOK"; then
  echo "ops-runbook should document drill:ingest-gate" >&2
  exit 1
fi
NIGHTLY_WF="$(cd "$ROOT/.." && pwd)/.github/workflows/nightly-ops.yml"
if [[ ! -f "$NIGHTLY_WF" ]] || ! grep -q 'DRILL_SKIP_SIMULATOR=1' "$NIGHTLY_WF"; then
  echo "missing nightly-ops workflow with DRILL_SKIP_SIMULATOR=1 drill" >&2
  exit 1
fi
if ! grep -q 'am-silence-drill' "$NIGHTLY_WF" || ! grep -q 'drill-am-silence.sh' "$NIGHTLY_WF"; then
  echo "nightly-ops missing am-silence-drill job" >&2
  exit 1
fi
echo "ingest gate drill helper ok"

if [[ "${SMOKE_REQUIRE_AM_WEBHOOK:-0}" == "1" ]]; then
  if [[ -z "${ALERTMANAGER_WEBHOOK_URL:-}" && -z "${ALERTMANAGER_SLACK_API_URL:-}" ]]; then
    echo "SMOKE_REQUIRE_AM_WEBHOOK=1 but neither ALERTMANAGER_SLACK_API_URL nor ALERTMANAGER_WEBHOOK_URL is set" >&2
    exit 1
  fi
  echo "Alertmanager notify URL is set (notify profile gate)"
fi

echo "== Grafana / runbook silence UX (static) =="
DASH_JSON="$ROOT/infrastructure/grafana/dashboards/platform-sli.json"
if [[ ! -f "$DASH_JSON" ]]; then
  echo "missing Platform SLI dashboard JSON: $DASH_JSON" >&2
  exit 1
fi
if ! grep -q 'localhost:9093/#/silences' "$DASH_JSON"; then
  echo "Platform SLI dashboard missing Alertmanager silences link" >&2
  exit 1
fi
if ! grep -q 'Silence UX / runbook' "$DASH_JSON"; then
  echo "Platform SLI dashboard missing Silence UX panel" >&2
  exit 1
fi
if ! grep -q 'rejectSpikeSilenceCmd' "$DASH_JSON"; then
  echo "Platform SLI silence UX should prefer GET /meta rejectSpikeSilenceCmd" >&2
  exit 1
fi
if ! grep -q 'rejectSpikeSilenceCmd' "$RUNBOOK"; then
  echo "ops-runbook should document GET /meta rejectSpikeSilenceCmd as canonical mute cmd" >&2
  exit 1
fi
echo "grafana + runbook prefer /meta rejectSpikeSilenceCmd"

GRAFANA_URL="${GRAFANA_URL:-http://localhost:3005}"
echo "== optional Grafana =="
if curl -sf "$GRAFANA_URL/api/health" >/dev/null 2>&1; then
  echo "grafana healthy at $GRAFANA_URL"
  # Anonymous search should list the provisioned Platform SLI dashboard.
  if curl -sf "$GRAFANA_URL/api/search?query=Platform" | grep -q 'marketstream-platform-sli'; then
    echo "grafana Platform SLI dashboard visible"
  else
    echo "grafana up but Platform SLI dashboard not found yet (provisioning lag?)" >&2
  fi
else
  echo "Grafana not up — skipped UI check"
fi

echo "== optional Prometheus / Alertmanager =="
if curl -sf "$PROM_URL/-/healthy" >/dev/null 2>&1; then
  rules_json="$(curl -sf "$PROM_URL/api/v1/rules")"
  rule_count="$(
    printf '%s' "$rules_json" | python3 -c '
import json,sys
d=json.load(sys.stdin)
groups=d.get("data",{}).get("groups",[])
print(sum(len(g.get("rules",[])) for g in groups))
'
  )"
  if [[ "$rule_count" -lt 1 ]]; then
    echo "Prometheus healthy but no alert rules loaded (check alerts.yml mount)" >&2
    exit 1
  fi
  echo "prometheus rules loaded: $rule_count"
  if ! printf '%s' "$rules_json" | grep -q 'marketstream:platform_ready:ratio'; then
    echo "recording rule marketstream:platform_ready:ratio not loaded — check recording-rules.yml mount" >&2
    exit 1
  fi
  echo "recording rules include platform_ready SLI"

  # Confirm Alertmanager is reachable from Prometheus config when AM is up.
  if curl -sf "$AM_URL/-/healthy" >/dev/null 2>&1; then
    echo "alertmanager healthy at $AM_URL"
    am_status="$(curl -sf "$PROM_URL/api/v1/alertmanagers")"
    if ! printf '%s' "$am_status" | grep -q '9093'; then
      echo "Prometheus does not list Alertmanager :9093 — check prometheus.yml alerting block" >&2
      exit 1
    fi
    echo "prometheus → alertmanager wiring ok"

    # Optional create→expire silence round-trip (no Slack secrets).
    if [[ -x "$AM_SILENCE" ]]; then
      silence_out="$(
        AM_URL="$AM_URL" bash "$AM_SILENCE" create \
          --alertname MarketStreamIngestionRejectSpike \
          --duration 5m \
          --comment 'smoke-apps silence round-trip' 2>&1
      )" || {
        echo "am:silence create failed: $silence_out" >&2
        exit 1
      }
      sid="$(
        printf '%s' "$silence_out" | sed -n 's/.*silence created: \([a-f0-9-]*\).*/\1/p' | head -1
      )"
      if [[ -z "$sid" ]]; then
        echo "am:silence create did not report silence id: $silence_out" >&2
        exit 1
      fi
      AM_URL="$AM_URL" bash "$AM_SILENCE" expire "$sid" >/dev/null
      echo "am:silence create→expire round-trip ok"
    fi
  else
    echo "alertmanager not up — skipped AM wiring check"
  fi
else
  echo "Prometheus not up — skipped rules/AM checks"
fi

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
