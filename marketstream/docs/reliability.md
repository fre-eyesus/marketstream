# Reliability

- Kafka producer is idempotent.
- Bar writes upsert on primary key to tolerate reprocessing.
- Services expose `/health` where applicable and Prometheus metrics on `9101`–`9105`.
- Delivery semantics: at-least-once (see ADR 005).
- Backend `loadConfig()` loads the first found `.env` (cwd, parent, or `MARKETSTREAM_ENV_FILE`) without overriding shell/CI variables.

## Processor durability

- **Open bars** are persisted in Redis (`bar:open:{symbol}:{interval}` + index) after every update and restored on startup / partition reclaim. Keys expire after `OPEN_BAR_TTL_SEC` (default 24h) to bound memory if a flush is skipped.
- **Last ticks / last bars** (`tick:last:{symbol}`, `bar:last:{symbol}:{interval}`) expire after `LAST_TICK_TTL_SEC` / `LAST_BAR_TTL_SEC` (default 24h) so idle symbols do not pin Redis forever.
- **Bucket roll**: a newer 1s bucket flushes the previous open bar (DB upsert, Kafka `market.bars`, Redis last-bar + pub/sub), then opens the new bucket.
- **Late ticks**: ticks whose bucket is older than the current open bar are merged into the closed bar via `mergeLateTickIntoBar` (OHLC merge, additive volume). Kafka is not re-emitted for every late tick.
- **Tick apply claims**: every bar path (open / update / roll / late) claims once in `bar_tick_applies` via `tickApplyKey`. Redeliveries skip bar mutation; claims are released if processing fails so Kafka retry can succeed.
- **Tick ingest claims**: `insertTick` claims `tick_ingest_applies` so redelivered ticks do not duplicate Timescale rows.
- **Idle flush**: a timer (`BAR_IDLE_FLUSH_MS`, default 500) flushes open bars whose bucket ended at least `BAR_IDLE_GRACE_MS` (default 250) ago, so sparse symbols still close bars without waiting for the next tick.

Invalid ticks are skipped without failing the handler. DB / Redis / Kafka write errors reject the handler so Kafka does not commit a lost tick.

## Alert durability

- Edge evaluation uses Redis-backed previous prices (`alert:last-price:{symbol}`).
- Previous price advances **only after** alert side effects succeed for that tick, so a crash mid-emit can re-fire on retry (at-least-once; duplicate triggers possible if some emits already succeeded).

## Integration tests

Live coverage lives in `apps/processor/src/pipeline.integration.test.ts`.

```bash
pnpm infra:up
pnpm bootstrap   # first time / after volume reset
RUN_INTEGRATION=1 pnpm test:integration
```

Without `RUN_INTEGRATION=1` the cases are skipped so unit CI stays offline-friendly.
The suite drives `createProcessorPipeline` against real Postgres, Redis, and Kafka:
tick roll → DB bar + Redis last/open keys + pub/sub fan-out, open-bar restore,
idle flush, and DB outage rejection.

## Product / E2E additions

- API supports alert create/disable, trigger history, and bar query validation.
- Dashboard reconnects WebSocket with backoff, sends app-level pings, and can manage alerts live.
- WebSocket server protocol-pings clients (`WEBSOCKET_PING_INTERVAL_MS`) and terminates missed pongs.
- WebSocket disconnects are counted (`marketstream_websocket_disconnects_total{reason}`) with a Prometheus spike alert.
- `/platform/ready` updates `marketstream_platform_ready` / `_failures_total` for gateway alerting.
  Failed checks do not publish `ready=0` or increment failures during
  `PLATFORM_READY_COLD_START_GRACE_SEC` (default 120s); the
  `MarketStreamPlatformNotReady` alert waits `for: 5m` after the gauge is `0`.
- Alert rules carry `runbook_url` annotations into `docs/ops-runbook.md#…` sections.
- Alert triggers dedupe on `(alert_id, ts)` so Kafka retries do not double-insert.
- HTTP ingestion E2E: `apps/ingestion/src/e2e.integration.test.ts` (spawn ingestion+processor).
- Auth-lite: email login issues Redis bearer sessions; alert CRUD/triggers are owner-scoped.
- Readiness: each service exposes `/ready` (and `/health` liveness). Metrics ports
  `9101`–`9105` also serve `/health` + `/ready` + `/metrics`. Probes check the
  deps that service needs (Postgres / Redis / Kafka) with a 2s timeout; failed
  readiness returns HTTP 503 with per-dependency latency/error.

```bash
RUN_INTEGRATION=1 pnpm test:integration
```

## MVP status

Shipped for local/demo operation: durable bars, claim-safe redelivery, auth-lite ownership,
platform ready, compose apps profile, GHCR publish, WS/processor/ingestion integration tests,
smoke / smoke:apps, Prometheus alert rules (including WS disconnect + platform-ready).
API/processor/web Docker images build locally.

## Remaining (beyond MVP)

- Auth-lite is email-only (no passwords/OAuth); tokens are opaque Redis sessions, not JWTs. `/auth/me` reports `activeSessions` (pruned index count) so operators can spot multi-device demos. Login enforces `AUTH_MAX_SESSIONS_PER_USER` (default 8; exposed as `/meta.authMaxSessionsPerUser`) by evicting lowest-TTL sessions after prune — keeps smoke multi-login from unbounded growth.
- Ingestion may require `INGESTION_API_KEY` / `INGESTION_IP_ALLOWLIST` (both off by default); rejects count as `unauthorized` / `ip_deny`.
- Single-node Compose is the reference deploy (see [ops-runbook.md](./ops-runbook.md)); no multi-region HA.
- Alert previous-price advance is still at-least-once (duplicate Kafka alert emits possible if Redis publish succeeds after a crash mid-emit before price commit — DB trigger rows stay unique).
- Alertmanager defaults to a **null receiver** (UI only); set `ALERTMANAGER_SLACK_API_URL` (native `slack_configs`) or `ALERTMANAGER_WEBHOOK_URL` for paging.
- Staging Slack drills: export a staging-only webhook, `pnpm infra:up`, then `SMOKE_REQUIRE_AM_WEBHOOK=1 pnpm smoke:apps` — never commit the URL (see ops-runbook).
- Host-process Prometheus scrapes use `host.docker.internal` (Compose `host-gateway`); compose-profile jobs scrape sibling service DNS and stay down when apps are not running.
- Blackbox + recording rules cover `/platform/ready` HTTP SLI; Compose Grafana (`:3005`) provisions the Platform SLI dashboard.
- Prometheus local retention defaults to 15d / 5GB (`PROMETHEUS_RETENTION_*`); optional remote_write overlay via `PROMETHEUS_REMOTE_WRITE_FILE` (credentials stay out of git).
- Dashboard countdowns `coldStartRemainingSec` from `/platform/ready` (seeded by `/meta`) while platform status is not ready.
  Serving that field from Compose requires rebuilt `api`/`web` images (scoped
  `docker compose … build api web` — see ops-runbook); avoid full multi-service rebuilds when only these are stale.
- Dashboard ingest reject totals prefer API `/meta` (`PROMETHEUS_URL` scrape) over
  ingestion `/health` so the browser stays CORS-free (see ADR 010).
- Grafana Platform SLI links Alertmanager silences + reject-spike runbook; mute
  drills with `pnpm am:silence` / `pnpm drill:ingest-gate` without committing secrets.
- Web dashboard deep-links Grafana SLI, Alertmanager silences, and Prometheus alerts;
  `MarketStreamIngestionRejectSpike` exposes a Prometheus `silence_cmd` annotation.
- Prefer `GET /meta` → `rejectSpikeSilenceCmd` as the canonical mute command (ADR
  011; Grafana silence UX + runbook tables point here). Dashboard **Copy silence_cmd**
  is always available in ops links (loads `/meta` when present; falls back to the
  shared constant). Shell helper: `pnpm meta:silence-cmd` (offline:
  `META_SILENCE_FALLBACK=1`).
- Prefer scoped `apps:rebuild:ui` / `ingestion` / `simulator`; skip
  `apps:rebuild:pipeline` unless processor / websocket / alert-worker changed.
- Staging Slack webhook drills stay out of git (shell export +
  `SMOKE_REQUIRE_AM_WEBHOOK=1`); prefer `pnpm drill:am-silence` when no paging is needed.
- Nightly ops runs `drill:am-silence` (ephemeral Alertmanager) and
  `drill:ingest-gate` (`DRILL_SKIP_SIMULATOR=1`) — see Dependabot header note.
- Host-process API needs `PROMETHEUS_URL=http://localhost:9090` for `/meta`
  `ingestRejectsByReason` (Compose api defaults to `http://prometheus:9090`).
