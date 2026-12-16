# HTTP API

Base URL: `http://localhost:3001`

OpenAPI stub: [`openapi.yaml`](./openapi.yaml) (also served at `GET /openapi.yaml`).
The stub documents CORS expose headers and the WebSocket ping protocol.

Responses include `X-Request-Id` (echoed from the request header when provided).
CORS exposes `X-Request-Id` (`Access-Control-Expose-Headers`) and allows it on requests.
Mutating JSON bodies are capped (~64KB, `API_MAX_BODY_BYTES`); oversized → **413**.
Mutating routes are rate-limited per client IP (`API_RATE_LIMIT_PER_SEC`, default 50/s) → **429**.

## Auth-lite

Email-only login for seeded users. Sessions are opaque bearer tokens in Redis
with a sliding TTL refreshed on authenticated requests (`AUTH_TOKEN_TTL_SEC`).
Per-user concurrency is capped by `AUTH_MAX_SESSIONS_PER_USER` (default 8): on
login, expired index members are pruned, then lowest-TTL (least-recently
touched) sessions are evicted so demo/smoke multi-login cannot inflate
`activeSessions` unbounded. `/meta` exposes `authMaxSessionsPerUser`.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/auth/login` | no | `{ "email": "demo@marketstream.local" }` → `{ token, expiresIn, activeSessions, user }` (count after cap enforcement) |
| GET | `/auth/me` | bearer | `{ user, expiresIn, activeSessions }` (remaining sliding TTL + live session count after prune) |
| POST | `/auth/logout` | bearer | Invalidate token |
| POST | `/auth/logout-all` | bearer | Revoke all sessions for the current user |

Seeded emails: `demo@marketstream.local`, `trader@marketstream.local`, `observer@marketstream.local`.

Send `Authorization: Bearer <token>` on owned routes.

## Public

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Liveness (`{ ok, service }`) |
| GET | `/meta` | Service metadata (version, auth mode, `authTokenTtlSec`, `authMaxSessionsPerUser`, `platformReadyColdStartGraceSec`, `platformReadyColdStartRemainingSec`, `rejectSpikeSilenceCmd`, CORS allow/expose headers, key routes). `rejectSpikeSilenceCmd` is the canonical mute command for `MarketStreamIngestionRejectSpike` (ADR [011](./decisions/011-reject-spike-silence-cmd.md); mirrors the Prometheus `silence_cmd` annotation and dashboard **Copy silence_cmd** / `pnpm meta:silence-cmd`). When `PROMETHEUS_URL` is set, may include CORS-free `ingestRejectsByReason` / `ingestRejectsSource` / `ingestRejectsScrapedAt` from Prometheus. |
| GET | `/openapi.yaml` | OpenAPI 3 stub |
| GET | `/ready` | Dependency readiness (Postgres, Redis, Kafka); **503** if any probe fails |
| GET | `/platform/ready` | Aggregates `PLATFORM_READY_URLS` service `/ready` checks; **503** if any fail or unset. Includes `coldStartRemainingSec`. Failed checks do not publish `marketstream_platform_ready=0` during `PLATFORM_READY_COLD_START_GRACE_SEC` (default 120s). |
| GET | `/instruments` | Active instruments (`?refresh=1` bypasses Redis cache) |
| POST | `/instruments/refresh` | Rebuild instruments Redis cache |
| GET | `/users` | Users (demo directory) |
| GET | `/bars/:symbol?interval=1s&limit=100` | Recent bars (`interval` ∈ 1s,1m,5m,1h; limit 1–500) |
| GET | `/ticks/last/:symbol` | Last tick from Redis |
| GET | `/ticks/:symbol?limit=50` | Recent ticks from TimescaleDB (limit 1–500) |

## Owned (requires bearer)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/alerts` | Your alert rules (`?all=1` includes disabled) |
| GET | `/alerts/:id` | Fetch one of **your** alert rules |
| POST | `/alerts` | Create alert `{ symbol, condition, threshold }` for **you** |
| DELETE | `/alerts/:id` | Soft-disable **your** alert |
| GET | `/alerts/triggers?symbol=&limit=` | Your recent fired alerts |

Ingestion (`http://localhost:3003`):

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Liveness plus `apiKeyGate`, `ipAllowlistSize`, and process-lifetime `rejectsByReason` counters (`invalid`, `rate_limit`, `unauthorized`, …). |
| GET | `/ready` | Kafka readiness + same gate flags (no reject counters). |
| POST | `/ticks` | Accept a tick JSON body (`Content-Type: application/json`, max ~64KB, rate-limited per IP). Optional gates: `INGESTION_API_KEY` (`X-API-Key` or Bearer) and `INGESTION_IP_ALLOWLIST` (403 when denied). |

WebSocket HTTP (`http://localhost:3002`): `/health`, `/ready` (Redis).
WS clients may send `{ "action": "ping" }` and receive `{ channel: "system", data: { message: "pong" } }`.
The server also sends protocol-level pings every `WEBSOCKET_PING_INTERVAL_MS` (default 30s; `0` disables) and terminates clients that miss a pong.
Optional filter: `{ "action": "subscribe", "symbols": ["AAPL"] }` or `{ "action": "subscribe_all" }`.

Status/metrics ports also expose `/health`, `/ready`, `/metrics`:
ingestion `9101`, processor `9102`, api `9103`, websocket `9104`, alert-worker `9105`.
