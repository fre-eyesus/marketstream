# Ops runbook (single-node Compose)

Reference deploy for demos and local staging. Not multi-region HA.

## Bring-up

```bash
cd marketstream
pnpm apps:up          # infra + bootstrap + apps + web + simulator (builds if needed)
# When images already exist locally, skip rebuild:
pnpm apps:up:nobuild  # or: docker compose --profile apps up -d --no-build
# App services pin image: marketstream-*:local so --no-build never invents a rebuild tag.
# After an older build that only produced :latest, retag once:
pnpm apps:tag:local
pnpm wait:ready       # poll /platform/ready until ok
pnpm smoke
pnpm smoke:apps       # compose profile + runbook anchors + Prometheus rules/AM (+ live if API up)
SMOKE_APPS_REQUIRE_UP=1 pnpm smoke:apps  # fail if API is not already reachable (no rebuild)
```

### Refresh observability config mounts

Grafana dashboards, Prometheus rules/alerts, and Alertmanager templates are
bind-mounted. After editing those files, recreate only the obs stack (no image
rebuild, no app restart):

```bash
pnpm obs:recreate
# equivalent:
# docker compose up -d --force-recreate --no-deps prometheus alertmanager grafana blackbox
```

### Refresh API/web images (cold-start countdown + dashboard)

`/meta` and `/platform/ready` expose `coldStartRemainingSec` /
`platformReadyColdStartRemainingSec` only after the **api** image includes that
code; the dashboard countdown needs a matching **web** image. Full
`pnpm apps:up` rebuilds every service and can take a long time — prefer a
scoped rebuild when only these fields are missing:

```bash
pnpm apps:rebuild:ui         # build + recreate api + web only
pnpm apps:rebuild:ingestion  # ingestion only (API key / rate-limit / rejects)
pnpm apps:rebuild:simulator  # simulator only
# Prefer the targets above. Only rebuild the heavy pipeline when processor,
# websocket, or alert-worker images changed (ingestion is included there too):
pnpm apps:rebuild:pipeline   # ingestion + processor + websocket + alert-worker
# equivalent:
# docker compose --profile apps build api web
# docker compose --profile apps up -d --no-build api web
curl -sf localhost:3001/meta | grep platformReadyColdStartRemainingSec
# Optional CORS-free ingest reject totals (Compose sets PROMETHEUS_URL=http://prometheus:9090):
curl -sf localhost:3001/meta | grep ingestRejectsByReason || true
# Canonical reject-spike mute command (no rebuild needed):
curl -sf localhost:3001/meta | grep rejectSpikeSilenceCmd || true
```

Host-process alternative: `pnpm infra:up && pnpm bootstrap && pnpm dev:services`.
For host-process API, set `PROMETHEUS_URL=http://localhost:9090` so `/meta` can scrape
reject totals without the browser calling ingestion directly.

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
| Alertmanager | `http://localhost:9093` |
| Grafana | `http://localhost:3005` |
| Blackbox | `http://localhost:9115` |

Failed `/ready` → **503** with per-dependency `ok` / `latencyMs` / `error`.

## Common failures

**Postgres unhealthy** — `docker compose logs postgres`; volume corruption → `pnpm apps:down` then recreate volumes only if data can be wiped.

**Redpanda not Healthy** — wait for `rpk cluster health`; recreate topics with `pnpm topics` if missing.

**API `/platform/ready` 503 with empty config** — set `PLATFORM_READY_URLS` (see `.env.example` / compose).

**Ingestion 429** — `INGESTION_RATE_LIMIT_PER_SEC` (default 200/IP/s); raise for benchmarks.

**Ingestion 401/403** — optional `INGESTION_API_KEY` / `INGESTION_IP_ALLOWLIST` gates. Empty
disables each. Simulator and `pnpm benchmark` forward `INGESTION_API_KEY` as `X-API-Key`.

### Exercise `INGESTION_API_KEY` (no secrets in git)

Default Compose leaves the gate **off**. Prefer the one-shot drill helper (generates a
disposable key, recreates ingestion+simulator, runs `smoke:ingest-gate` gate-on, then
tears the gate back down — never prints the key):

```bash
pnpm drill:ingest-gate
# Ingestion-only (skip simulator recreate; used by nightly CI):
DRILL_SKIP_SIMULATOR=1 pnpm drill:ingest-gate
# Leave gate on after the probe (manual tear-down later):
DRILL_KEEP_GATE=1 pnpm drill:ingest-gate
```

Manual equivalent without the helper:

```bash
# Disposable shell-only key (never commit / never paste into .env.example):
export INGESTION_API_KEY="drill-$(openssl rand -hex 8)"
docker compose --profile apps up -d --force-recreate --no-deps --no-build ingestion simulator
# Simulator reads the same env via compose interpolation when set before recreate.

pnpm smoke:ingest-gate   # static hygiene + live 401/202 when gate is on
# Tear down:
unset INGESTION_API_KEY
docker compose --profile apps up -d --force-recreate --no-deps --no-build ingestion simulator
```

`pnpm smoke:ingest-gate` / `pnpm drill:ingest-gate` never print the key. With the gate
off, smoke only asserts unauthenticated POST still works plus docs/hygiene checks.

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

## Alert runbook

Prometheus rules live in `infrastructure/prometheus/alerts.yml`. Each alert annotation
`runbook_url` points at the anchors below. Compose runs Alertmanager
(`http://localhost:9093`) with a **null receiver** by default so firings are visible
in the UI without external paging; Prometheus `alerting.alertmanagers` targets
`alertmanager:9093`.

### External paging (Slack / webhook)

Prefer native Alertmanager `slack_configs` (channel + username) when paging Slack:

```bash
export ALERTMANAGER_SLACK_API_URL=https://hooks.slack.com/services/...
export ALERTMANAGER_SLACK_CHANNEL='#marketstream-alerts'   # optional
export ALERTMANAGER_SLACK_USERNAME=MarketStream            # optional
pnpm infra:up   # recreates alertmanager to pick up the env
```

For a generic HTTP sink (or Slack without channel/username), set
`ALERTMANAGER_WEBHOOK_URL` instead — entrypoint renders
`alertmanager-webhook.yml.tpl`. Slack env wins when both are set. Leave both
unset for the safe null receiver.

Gate: `SMOKE_REQUIRE_AM_WEBHOOK=1 pnpm smoke:apps` fails if neither notify URL is set.

### Staging Slack webhook exercise (no secrets in git)

Use a **dedicated staging Incoming Webhook** (or Slack app webhook) that is not
shared with prod. Keep the URL in the shell / a private env file outside the
repo — never commit it to `.env.example`, Compose overrides, or ADRs.

```bash
# 1) Create/rotate a staging-only Slack webhook in your workspace admin UI.
# 2) Export in this shell only (or source a gitignored file):
export ALERTMANAGER_SLACK_API_URL='https://hooks.slack.com/services/…'  # staging
export ALERTMANAGER_SLACK_CHANNEL='#marketstream-staging'             # optional
unset ALERTMANAGER_WEBHOOK_URL   # Slack native path wins when both are set

# 3) Recreate Alertmanager so the entrypoint re-renders slack_configs:
pnpm infra:up
docker compose logs alertmanager 2>&1 | grep -i slack

# 4) Confirm config + fire a test page (Alertmanager UI also works):
curl -s http://localhost:9093/-/healthy
amtool alert add MarketStreamStagingDrill \
  --annotation=summary='staging Slack drill' \
  --annotation=description='safe to ignore' || true
# Or open http://localhost:9093 → Silences/Alerts and wait for a real rule,
# or temporarily lower a rule's `for:` in a private overlay.

# 5) Assert smoke gate sees a notify URL without printing the secret:
SMOKE_REQUIRE_AM_WEBHOOK=1 pnpm smoke:apps

# 6) Tear down paging when done (back to null receiver):
unset ALERTMANAGER_SLACK_API_URL ALERTMANAGER_SLACK_CHANNEL
pnpm infra:up
```

Do **not** paste webhook URLs into chat logs, PR descriptions, or committed
docs. Rotate the staging webhook after the drill if it was shared orally.

### Drill silences (no Slack secrets)

Mute noisy rules during a load or staging drill without changing `alerts.yml`
or configuring external paging. Uses Alertmanager’s HTTP API only:

```bash
pnpm am:silence create --alertname MarketStreamIngestionRejectSpike --duration 30m \
  --comment 'ingest load drill'
pnpm am:silence list
pnpm am:silence expire <silence-id>
```

`ALERTMANAGER_URL` defaults to `http://localhost:9093`. Silences expire
automatically at the end of `--duration` (e.g. `30m`, `1h`, `2h30m`).

### MarketStreamServiceDown

`up == 0` for 2m. Confirm the scrape job target in `infrastructure/prometheus/prometheus.yml`,
then `docker compose ps` / `pnpm apps:logs` for the named service. Host-process mode scrapes
`host.docker.internal:910x` (Compose sets `extra_hosts: host.docker.internal:host-gateway`
so Linux Docker resolves the host gateway).

### MarketStreamIngestionRejectSpike

Reject rate `> 5/s` for 5m. Inspect ingestion logs for schema failures; if load tests hit
429s, raise `INGESTION_RATE_LIMIT_PER_SEC` or slow the simulator (`SIM_INTERVAL_MS`).

**Quick links (local Compose):**

| Surface | URL / field |
|---------|-------------|
| Canonical mute command | API `GET /meta` → `rejectSpikeSilenceCmd` |
| Reject totals (CORS-free) | API `GET /meta` → `ingestRejectsByReason` (or ingestion `/health`) |
| Grafana Platform SLI (ingest rejects panel) | http://localhost:3005/d/marketstream-platform-sli |
| Alertmanager silences UI | http://localhost:9093/#/silences |
| Prometheus alert | http://localhost:9090/alerts |

During a known load drill, mute without changing `alerts.yml`. Prefer the command from
`GET /meta` → `rejectSpikeSilenceCmd` (single source of truth). The Prometheus alert
`silence_cmd` annotation and the web dashboard **Copy silence_cmd** control mirror that
same string:

```bash
# Canonical (prints the same string as dashboard Copy silence_cmd):
pnpm meta:silence-cmd
# API down? Same string from packages/shared (smoke-locked):
META_SILENCE_FALLBACK=1 pnpm meta:silence-cmd
# Equivalent (kept in sync by smoke-apps):
pnpm am:silence create --alertname MarketStreamIngestionRejectSpike --duration 30m \
  --comment 'ingest reject drill'
pnpm am:silence list
```

See ADR [011](./decisions/011-reject-spike-silence-cmd.md).

Quick create→expire hygiene (local or CI):

```bash
pnpm drill:am-silence
```

Grafana’s Platform SLI silence UX panel also points operators at `/meta.rejectSpikeSilenceCmd`
and deep-links Alertmanager silences + this runbook section.

### MarketStreamTickDuplicates

Elevated `marketstream_processor_tick_duplicates_total` for 10m. Usually Kafka redelivery
while claims work as designed — check processor lag, Postgres health, and that claim tables
exist (`pnpm migrate`). Sustained spikes with rising bar volume need a durability review.

### MarketStreamWebsocketDisconnectSpike

Disconnect rate `> 1/s` for 5m. Check reverse-proxy idle timeouts, client network flaps, and
`WEBSOCKET_PING_INTERVAL_MS` (protocol ping). Dashboard also sends app-level `action:ping`.

### MarketStreamPlatformNotReady

`marketstream_platform_ready == 0` for 5m. During `PLATFORM_READY_COLD_START_GRACE_SEC`
(default 120s) the API does **not** publish `0` / failure counters, so this alert should not
fire on a clean bring-up. After grace: `curl -s localhost:3001/platform/ready` and fix any
dependency with `ok: false`. Empty `PLATFORM_READY_URLS` always fails.

### MarketStreamPlatformReadyFailureSpike

Failure counter rate `> 0.2/s` for 5m. Same triage as platform-not-ready; look for flapping
deps (Redis/Kafka/Postgres) rather than a single cold-start miss.

### MarketStreamPlatformReadyProbeDown

Recording rule `marketstream:platform_ready_probe:success == 0` for 5m (blackbox HTTP probe of
`/platform/ready`). Confirm blackbox (`:9115`) and Prometheus scrape job `blackbox-platform`;
then triage like platform-not-ready. Recording rules also expose
`marketstream:platform_ready:ratio` and `marketstream:scrape_up:ratio`.

## Observability UIs

| UI | URL | Notes |
|----|-----|--------|
| Prometheus | http://localhost:9090 | Graph / Alerts; see queries below |
| Alertmanager | http://localhost:9093 | Firings (null receiver by default) |
| Grafana | http://localhost:3005 | Provisioned **MarketStream Platform SLI** dashboard (anonymous Viewer; admin/`admin` by default) |
| Blackbox | http://localhost:9115 | Probe exporter status |

### PromQL shortcuts (Prometheus UI)

```promql
marketstream:platform_ready:ratio
marketstream:platform_ready_probe:success
marketstream:platform_ready_probe:latency_seconds
marketstream:scrape_up:ratio
marketstream:websocket_disconnects:rate5m
marketstream:ingestion_rejects:rate5m
marketstream:ingestion_rejects_by_reason:rate5m
```

### Local retention + remote write

Compose Prometheus keeps a local TSDB with defaults
`PROMETHEUS_RETENTION_TIME=15d` and `PROMETHEUS_RETENTION_SIZE=5GB` (override in
`.env` before `pnpm infra:up`).

For long-term storage, use the optional remote_write overlay (credentials stay
out of git):

```bash
cp infrastructure/prometheus/remote-write.example.yml \
  ~/.config/marketstream/remote-write.yml
# edit: uncomment remote_write + fill url/auth
export PROMETHEUS_REMOTE_WRITE_FILE=$HOME/.config/marketstream/remote-write.yml
pnpm infra:up   # entrypoint merges overlay when remote_write: is present
```

Optional Compose overlay (same mount, explicit `-f`):
`infrastructure/prometheus/remote-write.overlay.compose.example.yml`.

`infrastructure/prometheus/remote-write.local.yml` is a comment-only stub mounted
by default. Do not commit tokens into the repo.
