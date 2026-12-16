#!/bin/sh
# Merge optional remote_write overlay into the base Prometheus config.
# Overlay path: PROMETHEUS_REMOTE_WRITE_CFG (default /etc/prometheus/remote-write.local.yml).
# Credentials stay out of git — point Compose at a host file outside the repo when needed.
set -eu

BASE_CFG="${PROMETHEUS_BASE_CFG:-/etc/prometheus/prometheus.yml}"
RW_CFG="${PROMETHEUS_REMOTE_WRITE_CFG:-/etc/prometheus/remote-write.local.yml}"
OUT="${PROMETHEUS_RUNTIME_CFG:-/tmp/prometheus.yml}"

cp "$BASE_CFG" "$OUT"

if [ -f "$RW_CFG" ] && [ -s "$RW_CFG" ] && grep -qE '^[[:space:]]*remote_write:' "$RW_CFG"; then
  printf '\n' >> "$OUT"
  cat "$RW_CFG" >> "$OUT"
  echo "prometheus: merged remote_write overlay from $RW_CFG" >&2
else
  echo "prometheus: no remote_write overlay (optional; see remote-write.example.yml)" >&2
fi

exec /bin/prometheus --config.file="$OUT" "$@"
