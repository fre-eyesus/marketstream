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
- Seeded demo / trader / observer accounts
- Dashboard: live WS ticks/bars, tick history, platform ready status
- Dashboard: copy bearer token; degraded platform status shows failing deps
- WebSocket protocol + app-level heartbeat (`WEBSOCKET_PING_INTERVAL_MS`, `action:ping`)
- API: `/ready`, `/platform/ready`, `/meta`, `/ticks/:symbol`, `GET /alerts/:id`
- Default + seeded symbols include NVDA and META

### Ops
- Compose `--profile apps` with bootstrap, resource limits, and service images
- GHCR publish workflow; CI integration job on master
- Ingestion/API CORS, body size caps, per-IP rate limits
- API CORS exposes `X-Request-Id` for browser correlation
- Simulator waits for ingestion `/ready` before the tick loop; retries on 429/5xx; `SIM_SYMBOLS` override
- `pnpm smoke` / `wait:ready` / Make targets / `reset:demo`
- Prometheus alert rules; structured HTTP access logs + `X-Request-Id`
- Docs: operating, ops-runbook, CONTRIBUTING, SECURITY, ADRs through 006
- Dependabot for npm + GitHub Actions; prepare-commit-msg strips Cursor co-authors
