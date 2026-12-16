# Operating MarketStream

Common Make targets (from `marketstream/`): `make help`, `make infra-up`, `make bootstrap`, `make apps-up`, `make integration`, `make smoke`, `make drill-ingest-gate`, `make drill-am-silence`, `make meta-silence-cmd`, `make obs-recreate`.

Failure triage: [ops-runbook.md](./ops-runbook.md).

## Local (host processes)

```bash
cp .env.example .env
pnpm install && pnpm build:packages
pnpm infra:up
pnpm bootstrap
pnpm dev:services
pnpm --filter @marketstream/web dev
```

Health:
- API deps: `curl -s localhost:3001/ready`
- Platform: `curl -s localhost:3001/platform/ready` (includes `coldStartRemainingSec`)
- Metrics: `localhost:9101`–`9105` (`/metrics`, `/health`, `/ready`)
- Prometheus `9090` · Alertmanager `9093` · Grafana `3005` (Platform SLI) · Blackbox `9115`

## Docker apps profile

```bash
pnpm apps:up                 # builds images, bootstraps, starts services + simulator + web
pnpm apps:rebuild:ui         # scoped api+web rebuild when only dashboard/meta fields are stale (~2m)
pnpm apps:rebuild:ingestion  # ingestion only (API key / rate-limit / rejectsByReason)
pnpm apps:rebuild:simulator  # simulator only
# Skip apps:rebuild:pipeline unless processor / websocket / alert-worker changed
# (it also rebuilds ingestion — prefer apps:rebuild:ingestion for ingest-only work).
pnpm apps:rebuild:pipeline   # ingestion+processor+websocket+alert-worker
pnpm drill:ingest-gate       # disposable INGESTION_API_KEY live gate-on drill (no secrets in git)
# DRILL_SKIP_SIMULATOR=1 pnpm drill:ingest-gate   # ingestion-only (CI nightly / lighter)
pnpm drill:am-silence        # Alertmanager silence create→expire (no Slack secrets)
pnpm obs:recreate            # force-recreate Prometheus/Alertmanager/Grafana/blackbox
pnpm apps:logs
pnpm apps:down
```

`GET /meta` may include `ingestRejectsByReason` when `PROMETHEUS_URL` is set
(Compose `api` defaults to `http://prometheus:9090`). For a host-process API with
Prometheus published on the host, set `PROMETHEUS_URL=http://localhost:9090` in
`.env` (see `.env.example`); empty disables the scrape.

Images on master are also published to `ghcr.io/<owner>/marketstream/<service>`.

## Integration tests

```bash
pnpm infra:up && pnpm bootstrap
RUN_INTEGRATION=1 pnpm test:integration
```

Covers processor durability, ingestion→bars e2e, and websocket Redis fan-out.

## Demo auth

```bash
curl -s -X POST localhost:3001/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"demo@marketstream.local"}'
```

Use the returned bearer token for `/alerts*`. Login is capped at
`AUTH_MAX_SESSIONS_PER_USER` (default 8; see `/meta.authMaxSessionsPerUser`);
`pnpm smoke` logs out afterward so repeated runs do not pile demo sessions.
