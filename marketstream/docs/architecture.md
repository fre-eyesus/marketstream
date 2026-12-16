# Architecture

MarketStream is an event-driven market data pipeline.

1. The **simulator** (or any producer) POSTs ticks to **ingestion**.
2. **Ingestion** validates with Zod (JSON, size-capped) and publishes to Kafka topic `market.ticks` keyed by symbol.
3. **Processor** consumes ticks, claim-dedupes ingest + bar applies, writes TimescaleDB, updates Redis last-tick keys, publishes Redis `channel:ticks`, and aggregates **1s OHLC bars** into `market.bars` / DB / `channel:bars` (with late-tick merge and idle flush).
4. **Alert worker** consumes ticks, evaluates active rules, writes triggers (deduped on alert_id+ts), publishes `market.alerts` and `channel:alerts`.
5. **API** serves auth-lite sessions, owned alerts, instruments, bars, `/ready`, and `/platform/ready`.
6. **WebSocket** fans out Redis pub/sub messages to browsers (optional symbol filter).
7. **Web** renders live prices, recent bars, auth, and platform readiness.

Delivery is **at-least-once** (Kafka auto-commit after handler). Partitioning by symbol keeps per-symbol ordering. Local/prod packaging uses Compose `--profile apps` and GHCR images.

See [reliability.md](./reliability.md) and ADRs `001`–`006`.
