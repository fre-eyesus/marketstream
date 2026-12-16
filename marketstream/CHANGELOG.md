# Changelog

## 0.1.0

### Pipeline
- Durable open bars in Redis with idle flush, late-tick merge, and open-bar TTL
- Last-tick / last-bar Redis keys expire via `LAST_TICK_TTL_SEC` / `LAST_BAR_TTL_SEC` (default 24h)
- Tick ingest + bar apply claims to survive Kafka redelivery without double volume
- Alert trigger dedupe on `(alert_id, ts)` with duplicate skip metrics
- Alert last-price edge keys expire; worker refreshes rule cache on an interval

### Product
- Auth-lite caps concurrent sessions per user (`AUTH_MAX_SESSIONS_PER_USER`, default 8); login prunes expired index members then evicts lowest-TTL sessions; `/meta.authMaxSessionsPerUser` + dashboard show the cap
- API `/meta` optionally scrapes Prometheus for `ingestRejectsByReason` (CORS-free; `PROMETHEUS_URL`)
- API `/meta` always includes `rejectSpikeSilenceCmd` (parity with alert annotation)
- Dashboard prefers `/meta` ingest reject totals, falls back to ingestion `/health`
- Dashboard copies reject-spike `silence_cmd` when ingest rejects > 0 (parity with alerts.yml)
- Dashboard deep-links Grafana Platform SLI, Alertmanager silences, and Prometheus alerts
- Web image bakes `NEXT_PUBLIC_INGESTION_URL` + Grafana/Alertmanager URLs (Compose build args)
- Grafana Platform SLI: Alertmanager silence + reject-spike runbook links; silence UX panel
- Auth-lite email sessions with sliding TTL, logout, and logout-all
- `/auth/me` returns `{ user, expiresIn, activeSessions }`; dashboard shows session countdown + device count
- Seeded demo / trader / observer accounts
- Dashboard: live WS ticks/bars, tick history, platform ready status, WS peer count
- Dashboard: ingest reject reason breakdown from ingestion `/health` (`rejectsByReason`)
- Dashboard: cold-start grace countdown; copy bearer token; degraded status shows failing deps
- Ingestion `/health` exposes `rejectsByReason` counters (process-lifetime)
- WebSocket protocol + app-level heartbeat (`WEBSOCKET_PING_INTERVAL_MS`, `action:ping`)
- API: `/ready`, `/platform/ready`, `/meta` (auth TTL + CORS), `/ticks/:symbol`, `GET /alerts/:id`
- OpenAPI stub documents CORS expose headers, WS ping protocol, and ingestion `/ticks` gates
- SECURITY notes for ingest gates and secrets hygiene (Slack / remote_write / API key)
- Default + seeded symbols include NVDA and META

### Ops
- ADR 011: `/meta.rejectSpikeSilenceCmd` is the canonical reject-spike mute; `META_SILENCE_FALLBACK=1` for offline shells
- Prefer `GET /meta` → `rejectSpikeSilenceCmd` as canonical mute cmd (Grafana + runbook); `pnpm meta:silence-cmd`
- Dashboard **Copy silence_cmd** always available in ops links (not only when rejects > 0); shows shared vs `/meta` source
- Login panel shows `authTokenTtlSec` from `/meta`; `make help` lists common ops targets
- OpenAPI `Meta` schema documents `rejectSpikeSilenceCmd`
- Scoped rebuild guidance: skip `apps:rebuild:pipeline` unless processor/WS/alert-worker change
- Dependabot notes nightly `am-silence-drill` + `ingest-gate-drill` after image bumps
- SECURITY staging Slack webhook drill stays out of git (`SMOKE_REQUIRE_AM_WEBHOOK=1`)
- README / `.env.example` host-process `PROMETHEUS_URL=http://localhost:9090` snip for `/meta` rejects
- Reject-spike alert exposes Prometheus `silence_cmd` → `pnpm am:silence create …`
- `pnpm drill:am-silence` create→expire round-trip against live Alertmanager
- Nightly CI `drill:am-silence` against ephemeral Alertmanager + `drill:ingest-gate` (Compose)
- Nightly CI `drill:ingest-gate` against ephemeral Compose (tools+ingestion only; `DRILL_SKIP_SIMULATOR=1`)
- `pnpm am:silence` creates/lists/expires Alertmanager silences for drills (no Slack secrets)
- `smoke:apps` create→expire Alertmanager silence round-trip when AM is up
- `pnpm obs:recreate` force-recreates Prometheus/Alertmanager/Grafana/blackbox (config mounts only)
- `pnpm smoke:ingest-gate` static + optional live checks for `INGESTION_API_KEY` (never prints secrets)
- `pnpm drill:ingest-gate` disposable-key live gate-on drill + automatic tear-down
- `pnpm smoke` asserts `/meta` ingestRejectsByReason when `prometheusUrlConfigured`
- Make targets: `smoke-ingest-gate`, `drill-ingest-gate`, `am-silence`, `obs-recreate`
- Compose overlay example for out-of-repo Prometheus `remote_write` mounts
- Dependabot docker ecosystem for Compose images; CI `smoke-config` runs `smoke:apps`
- Compose `--profile apps` with bootstrap, resource limits, and service images
- GHCR publish workflow; CI integration job on master
- Ingestion/API CORS, body size caps, per-IP rate limits
- Optional ingestion `INGESTION_API_KEY` + `INGESTION_IP_ALLOWLIST` gates (off by default)
- API CORS exposes `X-Request-Id` for browser correlation; error JSON includes `requestId`
- Dashboard shows last `X-Request-Id` after API errors (copy for support)
- Simulator waits for ingestion `/ready` before the tick loop; retries on 429/5xx; `SIM_SYMBOLS` override
- `pnpm smoke` / `smoke:apps` / `wait:ready` / Make targets / `reset:demo`
- `smoke:apps` validates alert `runbook_url` anchors; live smoke only when API is up (`SMOKE_APPS_REQUIRE_UP=1` to require it)
- `smoke:apps` verifies Prometheus alert rules load and Alertmanager wiring when those services are up
- Compose Alertmanager (null receiver by default) + optional `ALERTMANAGER_WEBHOOK_URL` Slack/HTTP paging
- Native Alertmanager `slack_configs` via `ALERTMANAGER_SLACK_API_URL` (+ channel/username)
- Ops-runbook staging Slack webhook exercise (secrets stay out of git)
- Prometheus `alerting` + `host.docker.internal:host-gateway`
- Blackbox exporter probes `/platform/ready`; recording rules `marketstream:platform_ready*` / `scrape_up:ratio`
- Compose Grafana (`:3005`) with provisioned Platform SLI dashboard (ready ratio, blackbox latency, WS disconnects, ingest rejects)
- Recording rules `marketstream:websocket_disconnects:rate5m` / `marketstream:ingestion_rejects:rate5m` / `marketstream:ingestion_rejects_by_reason:rate5m`
- `smoke:apps` checks Grafana health + Platform SLI dashboard when `:3005` is up
- Prometheus local retention (15d / 5GB defaults) + `remote-write.example.yml` for long-term stores
- Optional Prometheus `remote_write` overlay via entrypoint + `PROMETHEUS_REMOTE_WRITE_FILE` (secrets out of git)
- `pnpm apps:up:nobuild` + pinned `image: marketstream-*:local`; `pnpm apps:tag:local` retags older builds
- `pnpm apps:rebuild:ui` rebuilds/recreates only api+web (cold-start countdown + dashboard)
- `pnpm apps:rebuild:ingestion` / `pipeline` / `simulator` for scoped image rebuilds
- Prometheus alerts for WS disconnect spikes, platform-ready failures, and blackbox probe down
- Alert annotations include `runbook_url` → `docs/ops-runbook.md` sections
- `PLATFORM_READY_COLD_START_GRACE_SEC` suppresses not-ready metrics; `MarketStreamPlatformNotReady` pending `5m`
- `/meta` + `/platform/ready` expose `coldStartRemainingSec`; dashboard countdowns remaining grace
- Ops-runbook scoped `api`/`web` rebuild path so Compose serves cold-start countdown without full apps rebuild
- Unit + HTTP tests for cold-start metric silence; error JSON `requestId` attach
- WebSocket `/ready` uses a non-subscriber Redis client (subscriber-mode PING no longer fails ready)
- Metrics: `marketstream_websocket_disconnects_total`, `marketstream_platform_ready*`
- Docs: operating, ops-runbook, CONTRIBUTING, SECURITY, ADRs through 010
- Dependabot for npm + GitHub Actions; prepare-commit-msg strips Cursor co-authors
