# Changelog

## 0.1.0

### Pipeline
- Durable open bars in Redis with idle flush, late-tick merge, and open-bar TTL
- Last-tick / last-bar Redis keys expire via `LAST_TICK_TTL_SEC` / `LAST_BAR_TTL_SEC` (default 24h)
- Tick ingest + bar apply claims to survive Kafka redelivery without double volume
- Alert trigger dedupe on `(alert_id, ts)` with duplicate skip metrics
- Alert last-price edge keys expire; worker refreshes rule cache on an interval

### Product
- Auth-lite email sessions with sliding TTL, logout, and logout-all
- `/auth/me` returns `{ user, expiresIn }`; dashboard shows a live session countdown
- Seeded demo / trader / observer accounts
- Dashboard: live WS ticks/bars, tick history, platform ready status, WS peer count
- Dashboard: copy bearer token; degraded platform status shows failing deps
- WebSocket protocol + app-level heartbeat (`WEBSOCKET_PING_INTERVAL_MS`, `action:ping`)
- API: `/ready`, `/platform/ready`, `/meta` (auth TTL + CORS), `/ticks/:symbol`, `GET /alerts/:id`
- OpenAPI stub documents CORS expose headers and WS ping protocol
- Default + seeded symbols include NVDA and META

### Ops
- Compose `--profile apps` with bootstrap, resource limits, and service images
- GHCR publish workflow; CI integration job on master
- Ingestion/API CORS, body size caps, per-IP rate limits
- API CORS exposes `X-Request-Id` for browser correlation; error JSON includes `requestId`
- Dashboard shows last `X-Request-Id` after API errors (copy for support)
- Simulator waits for ingestion `/ready` before the tick loop; retries on 429/5xx; `SIM_SYMBOLS` override
- `pnpm smoke` / `smoke:apps` / `wait:ready` / Make targets / `reset:demo`
- `smoke:apps` validates alert `runbook_url` anchors; live smoke only when API is up (`SMOKE_APPS_REQUIRE_UP=1` to require it)
- Prometheus alerts for WS disconnect spikes and platform-ready failures
- Alert annotations include `runbook_url` → `docs/ops-runbook.md` sections
- `PLATFORM_READY_COLD_START_GRACE_SEC` suppresses not-ready metrics; `MarketStreamPlatformNotReady` pending `5m`
- Metrics: `marketstream_websocket_disconnects_total`, `marketstream_platform_ready*`
- Docs: operating, ops-runbook, CONTRIBUTING, SECURITY, ADRs through 006
- Dependabot for npm + GitHub Actions; prepare-commit-msg strips Cursor co-authors
