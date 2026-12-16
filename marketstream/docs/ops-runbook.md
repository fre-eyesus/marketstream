# Ops runbook (single-node Compose)

Reference deploy for demos and local staging. Not multi-region HA.

## Bring-up

```bash
cd marketstream
pnpm apps:up          # infra + bootstrap + apps + web + simulator
pnpm wait:ready       # poll /platform/ready until ok
pnpm smoke
pnpm smoke:apps       # compose profile config check (+ live smoke if API up)
```

Host-process alternative: `pnpm infra:up && pnpm bootstrap && pnpm dev:services`.

## Health map

| Check | URL |
|-------|-----|
| Platform | `GET :3001/platform/ready` |
| API deps | `GET :3001/ready` |
| Ingestion | `GET :3003/ready` |
| WebSocket | `GET :3002/ready` |
| Processor | `GET :9102/ready` |
| Alert worker | `GET :9105/ready` |
| Prometheus | `http://localhost:9090` |

Failed `/ready` → **503** with per-dependency `ok` / `latencyMs` / `error`.

## Common failures

**Postgres unhealthy** — `docker compose logs postgres`; volume corruption → `pnpm apps:down` then recreate volumes only if data can be wiped.

**Redpanda not Healthy** — wait for `rpk cluster health`; recreate topics with `pnpm topics` if missing.

**API `/platform/ready` 503 with empty config** — set `PLATFORM_READY_URLS` (see `.env.example` / compose).

**Ingestion 429** — `INGESTION_RATE_LIMIT_PER_SEC` (default 200/IP/s); raise for benchmarks.

**Duplicate bar volume** — should not happen after claim tables; check `marketstream_processor_tick_duplicates_total`.

## Backup / reset (destructive)

```bash
pnpm reset:demo   # stops compose, deletes volumes, infra:up + bootstrap
pnpm apps:up
```

## Shutdown

```bash
pnpm apps:down
# or host processes: SIGTERM the `pnpm dev:services` tree
```
