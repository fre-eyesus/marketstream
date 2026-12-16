# MarketStream

Real-time market data platform: simulator → ingestion → Kafka → processor → TimescaleDB/Redis → API / WebSocket / alerts → web UI.

## Stack

- **Node 22 + pnpm** TypeScript monorepo
- **Redpanda** (Kafka API) for ticks, bars, alerts
- **Redis** for hot ticks and pub/sub fan-out
- **TimescaleDB** for ticks, bars, alert history
- **Next.js** dashboard

## Quick start

Run from the `marketstream/` directory inside the repository (Node 22+ and pnpm required).

```bash
cp .env.example .env
pnpm install
pnpm build:packages
pnpm infra:up
# Wait for dependencies to report healthy: docker compose ps
pnpm bootstrap
pnpm dev:services
```

In a second terminal, from the same directory:

```bash
pnpm --filter @marketstream/web dev
```

Open [http://localhost:3000](http://localhost:3000).

Backends load `.env` automatically via `loadConfig()` (shell/CI vars win). Put
dashboard overrides in `apps/web/.env.local`.

When the API runs as a **host process** (not the Compose `api` service) and you
want CORS-free ingest reject totals on `GET /meta`, set:

```bash
# Host-process API → Prometheus on the published Compose port
PROMETHEUS_URL=http://localhost:9090
```

Compose already defaults `PROMETHEUS_URL=http://prometheus:9090` inside the
`api` container. Leave it empty to disable the scrape. See `.env.example`.

Run `pnpm build`, `pnpm typecheck`, and `pnpm test` to verify changes.
With infra up, run live pipeline checks via `RUN_INTEGRATION=1 pnpm test:integration`.
See [operating](docs/operating.md), [reliability](docs/reliability.md), [architecture](docs/architecture.md), [CHANGELOG](CHANGELOG.md), and [CONTRIBUTING](../CONTRIBUTING.md).

## Services

| Service | Port | Role |
|---------|------|------|
| web | 3000 | Dashboard |
| api | 3001 | REST (auth-lite, instruments, bars, owned alerts) |
| websocket | 3002 | Live tick/bar/alert stream |
| ingestion | 3003 | HTTP tick intake → Kafka |
| processor | — | Ticks → 1s bars, DB, Redis |
| alert-worker | — | Rule evaluation |
| simulator | — | Synthetic ticks |

Metrics / status ports: `9101`–`9105` (`/metrics`, `/health`, `/ready`). Prometheus: `9090`. Grafana: `3005` (Platform SLI dashboard). Alertmanager: `9093`.
Check service readiness with `curl -s localhost:3001/ready`, or the whole stack with `curl -s localhost:3001/platform/ready`.

## Scripts

- `pnpm infra:up` / `infra:down` — Docker deps only
- `pnpm apps:up` / `apps:down` — build and run all app containers (`--profile apps`), including bootstrap (topics/migrate/seed)
- `pnpm apps:rebuild:ui` — rebuild/recreate only api + web (dashboard / cold-start fields)
- `pnpm apps:rebuild:ingestion` / `apps:rebuild:simulator` — scoped rebuilds without full `apps:up`
- `pnpm apps:rebuild:pipeline` — only when processor / websocket / alert-worker changed (also rebuilds ingestion)
- `pnpm drill:am-silence` — Alertmanager silence create→expire hygiene (no Slack secrets)
- `pnpm meta:silence-cmd` — print `GET /meta` → `rejectSpikeSilenceCmd` (canonical mute cmd; `META_SILENCE_FALLBACK=1` if API down)
- `pnpm drill:ingest-gate` — disposable `INGESTION_API_KEY` live gate-on drill (no secrets in git)
- `pnpm topics` — create Kafka topics
- `pnpm migrate` — Timescale schema
- `pnpm seed` — demo instruments/user/alert
- `pnpm bootstrap` — topics + migrate + seed
- `pnpm benchmark` — POST ticks at ingestion

## Docker apps profile

```bash
pnpm apps:up          # infra + bootstrap + api/ingestion/processor/websocket/alert-worker/web/simulator
curl -s localhost:3001/health
```

CI builds each image and pushes to GHCR on `master` (`ghcr.io/<owner>/marketstream/<service>`).

## Data flow

```
simulator → ingestion → market.ticks → processor ─┬→ TimescaleDB
                                                  ├→ Redis pub/sub
                                                  └→ market.bars
market.ticks → alert-worker → market.alerts + Redis alerts channel
web ← API (history) + WebSocket (live)
```
