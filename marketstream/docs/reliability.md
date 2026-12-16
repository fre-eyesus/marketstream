# Reliability

- Kafka producer is idempotent.
- Bar writes upsert on primary key to tolerate reprocessing.
- Services expose `/health` where applicable and Prometheus metrics on `9101`–`9105`.
- Delivery semantics: at-least-once (see ADR 005).
- Backend `loadConfig()` loads the first found `.env` (cwd, parent, or `MARKETSTREAM_ENV_FILE`) without overriding shell/CI variables.

## Processor durability

- **Open bars** are persisted in Redis (`bar:open:{symbol}:{interval}` + index) after every update and restored on startup / partition reclaim.
- **Bucket roll**: a newer 1s bucket flushes the previous open bar (DB upsert, Kafka `market.bars`, Redis last-bar + pub/sub), then opens the new bucket.
- **Late ticks**: ticks whose bucket is older than the current open bar are merged into the closed bar via `mergeLateTickIntoBar` (OHLC merge, additive volume). Each tick is claimed once in `bar_tick_applies` (`tickApplyKey`); redeliveries skip volume and Redis fan-out. Kafka is not re-emitted for every late tick.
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
- Dashboard reconnects WebSocket with backoff and can manage alerts live.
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

## Remaining gaps

- Auth-lite is email-only (no passwords/OAuth); tokens are opaque Redis sessions, not JWTs.
- Dashboard does not open a raw WebSocket assertion in automated tests (fan-out covered via Redis channels the WS layer uses).
- Open-bucket redelivery can still inflate in-memory/Redis open-bar volume before flush (closed-bar late path is claim-safe).
- Image publish pipeline is validate-only (`docker.yml`), not a registry push.
- No aggregated “platform ready” gateway yet (check each service `/ready`).
