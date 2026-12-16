#!/usr/bin/env bash
# Create / list / expire Alertmanager silences for local drills.
# No Slack secrets required — uses the Alertmanager HTTP API only.
set -euo pipefail

AM_URL="${ALERTMANAGER_URL:-http://localhost:9093}"
CMD="${1:-}"
shift || true

usage() {
  cat <<'EOF'
Usage:
  pnpm am:silence create [--alertname NAME] [--duration 1h] [--comment TEXT] [--matchers k=v ...]
  pnpm am:silence list
  pnpm am:silence expire <silence-id>

Env:
  ALERTMANAGER_URL   default http://localhost:9093

Examples (drills — mute paging noise without changing rules):
  pnpm am:silence create --alertname MarketStreamIngestionRejectSpike --duration 30m \
    --comment 'staging ingest drill'
  pnpm am:silence create --matchers alertname=MarketStreamServiceDown severity=warning
  pnpm am:silence list
  pnpm am:silence expire <id>
EOF
}

iso_now() {
  date -u +"%Y-%m-%dT%H:%M:%SZ"
}

# Parse durations like 30m, 1h, 2h30m, 90s → seconds.
duration_to_seconds() {
  local raw="$1"
  local total=0
  local rest="$raw"
  while [[ -n "$rest" ]]; do
    if [[ "$rest" =~ ^([0-9]+)([smhd])(.*)$ ]]; then
      local n="${BASH_REMATCH[1]}"
      local u="${BASH_REMATCH[2]}"
      rest="${BASH_REMATCH[3]}"
      case "$u" in
        s) total=$((total + n)) ;;
        m) total=$((total + n * 60)) ;;
        h) total=$((total + n * 3600)) ;;
        d) total=$((total + n * 86400)) ;;
      esac
    else
      echo "invalid duration: $raw (use e.g. 30m, 1h, 2h30m)" >&2
      exit 1
    fi
  done
  if (( total < 1 )); then
    echo "duration must be >= 1s" >&2
    exit 1
  fi
  echo "$total"
}

iso_plus_seconds() {
  local secs="$1"
  date -u -d "+${secs} seconds" +"%Y-%m-%dT%H:%M:%SZ" 2>/dev/null \
    || date -u -v="+${secs}S" +"%Y-%m-%dT%H:%M:%SZ"
}

require_am() {
  if ! curl -sf "$AM_URL/-/healthy" >/dev/null 2>&1; then
    echo "Alertmanager not healthy at $AM_URL (pnpm infra:up?)" >&2
    exit 1
  fi
}

case "$CMD" in
  ""|-h|--help|help)
    usage
    exit 0
    ;;
  create)
    require_am
    alertname=""
    duration="1h"
    comment="marketstream drill silence"
    matchers=()
    while (($# > 0)); do
      case "$1" in
        --alertname)
          alertname="${2:-}"
          shift 2
          ;;
        --duration)
          duration="${2:-}"
          shift 2
          ;;
        --comment)
          comment="${2:-}"
          shift 2
          ;;
        --matchers)
          shift
          while (($# > 0)) && [[ "$1" != --* ]]; do
            matchers+=("$1")
            shift
          done
          ;;
        *)
          echo "unknown create option: $1" >&2
          usage >&2
          exit 1
          ;;
      esac
    done
    if [[ -n "$alertname" ]]; then
      matchers+=("alertname=${alertname}")
    fi
    if ((${#matchers[@]} == 0)); then
      echo "provide --alertname or --matchers k=v" >&2
      exit 1
    fi
    secs="$(duration_to_seconds "$duration")"
    starts="$(iso_now)"
    ends="$(iso_plus_seconds "$secs")"
    matchers_json="$(
      python3 - "$comment" "$starts" "$ends" "${matchers[@]}" <<'PY'
import json, sys
comment, starts, ends = sys.argv[1], sys.argv[2], sys.argv[3]
raw = sys.argv[4:]
ms = []
for item in raw:
    if "=" not in item:
        raise SystemExit(f"matcher must be key=value, got: {item}")
    name, value = item.split("=", 1)
    ms.append({"name": name, "value": value, "isRegex": False, "isEqual": True})
body = {
    "matchers": ms,
    "startsAt": starts,
    "endsAt": ends,
    "createdBy": "marketstream-am-silence",
    "comment": comment,
}
print(json.dumps(body))
PY
    )"
    resp="$(curl -sf -X POST "$AM_URL/api/v2/silences" \
      -H 'Content-Type: application/json' \
      -d "$matchers_json")"
    echo "$resp"
    sid="$(python3 -c 'import json,sys; print(json.load(sys.stdin).get("silenceID",""))' <<<"$resp")"
    if [[ -n "$sid" ]]; then
      echo "silence created: $sid (until $ends)" >&2
    fi
    ;;
  list)
    require_am
    curl -sf "$AM_URL/api/v2/silences" | python3 -c "
import json, sys
rows = json.load(sys.stdin)
active = [s for s in rows if s.get('status', {}).get('state') == 'active']
print('%d active / %d total' % (len(active), len(rows)))
for s in sorted(active, key=lambda x: x.get('endsAt', '')):
    mid = s.get('id', '?')
    comment = s.get('comment', '')
    ends = s.get('endsAt', '')
    ms = ','.join('%s=%s' % (m.get('name'), m.get('value')) for m in s.get('matchers', []))
    print('%s\t until=%s\t %s\t %s' % (mid, ends, ms, comment))
"
    ;;
  expire)
    require_am
    sid="${1:-}"
    if [[ -z "$sid" ]]; then
      echo "usage: pnpm am:silence expire <silence-id>" >&2
      exit 1
    fi
    curl -sf -X DELETE "$AM_URL/api/v2/silence/$sid" >/dev/null
    echo "expired silence: $sid"
    ;;
  *)
    echo "unknown command: $CMD" >&2
    usage >&2
    exit 1
    ;;
esac
