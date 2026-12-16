# Reliability

- Kafka producer is idempotent.
- Bar writes upsert on primary key to tolerate reprocessing.
- Services expose `/health` where applicable and Prometheus metrics on `9101`–`9105`.
- Delivery semantics: at-least-once (see ADR 005).
- Backend `loadConfig()` loads the first found `.env` (cwd, parent, or `MARKETSTREAM_ENV_FILE`) without overriding shell/CI variables.

## Processor durability

- **Open bars** are persisted in Redis (`bar:open:{symbol}:{interval}` + index) after every update and restored on startup / partition reclaim.
- **Bucket roll**: a newer 1s bucket flushes the previous open bar (DB upsert, Kafka `market.bars`, Redis last-bar + pub/sub), then opens the new bucket.
- **Late ticks**: ticks whose bucket is older than the current open bar are merged into the closed bar via `mergeLateTickIntoBar` (OHLC merge, additive volume). Redis last-bar / pub/sub are updated; Kafka is not re-emitted for every late tick.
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

## Remaining gaps

- End-to-end coverage through HTTP ingestion + WebSocket client (current tests hit the processor pipeline and Redis fan-out directly).
- WebSocket reconnect handling in the dashboard and API query-limit validation.
- Late-tick volume can inflate under tick redelivery into an already-closed bar.
- Alert emit is not per-alert idempotent (no dedupe key); duplicates are possible after partial success.
