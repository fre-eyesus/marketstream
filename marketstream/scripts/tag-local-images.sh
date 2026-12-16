#!/usr/bin/env bash
# Point marketstream-*:local at the newest built images so apps:up:nobuild works
# after a prior compose build that only produced :latest / project tags.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

map_service_image() {
  case "$1" in
    api) echo marketstream-api ;;
    ingestion) echo marketstream-ingestion ;;
    processor) echo marketstream-processor ;;
    websocket) echo marketstream-websocket ;;
    alert-worker) echo marketstream-alert-worker ;;
    web) echo marketstream-web ;;
    bootstrap|simulator) echo marketstream-tools ;;
    *) return 1 ;;
  esac
}

tagged=0
for svc in api ingestion processor websocket alert-worker web bootstrap simulator; do
  dest="$(map_service_image "$svc"):local"
  # Prefer an existing :latest of the same dest name, else the image currently used by the container.
  src=""
  base="$(map_service_image "$svc")"
  if docker image inspect "${base}:latest" >/dev/null 2>&1; then
    src="${base}:latest"
  elif docker image inspect "$dest" >/dev/null 2>&1; then
    echo "already tagged: $dest"
    continue
  else
    # Compose project image without registry (e.g. marketstream-api)
    if docker image inspect "$base" >/dev/null 2>&1; then
      src="$base"
    fi
  fi
  # bootstrap/simulator historically used marketstream-bootstrap / marketstream-simulator
  if [[ -z "$src" && "$svc" == "bootstrap" ]] && docker image inspect marketstream-bootstrap:latest >/dev/null 2>&1; then
    src=marketstream-bootstrap:latest
  fi
  if [[ -z "$src" && "$svc" == "simulator" ]] && docker image inspect marketstream-simulator:latest >/dev/null 2>&1; then
    src=marketstream-simulator:latest
  fi
  if [[ -z "$src" ]]; then
    echo "skip $svc — no source image found for $dest" >&2
    continue
  fi
  docker tag "$src" "$dest"
  echo "tagged $src → $dest"
  tagged=$((tagged + 1))
done

if (( tagged == 0 )); then
  echo "no images tagged; run pnpm apps:up once to build" >&2
  exit 1
fi
echo "tagged $tagged local image(s); pnpm apps:up:nobuild is safe"
