#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "Stopping apps profile (if running)..."
pnpm apps:down || true
pnpm infra:down || true

echo "Removing local data volumes..."
docker volume rm -f marketstream_postgres_data marketstream_redis_data marketstream_redpanda_data marketstream_prometheus_data 2>/dev/null || true

echo "Starting infra + bootstrap..."
pnpm infra:up
pnpm bootstrap

echo "Demo reset complete. Run pnpm apps:up or pnpm dev:services next."
