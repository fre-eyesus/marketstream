# 005 At-least-once delivery

## Status

Accepted

## Context

Exactly-once end-to-end across Kafka, DB, and Redis is complex for an MVP.

## Decision

Use at-least-once processing with idempotent bar upserts on `(symbol, interval, start_ts)`.

## Consequences

Tick rows and bar volume are protected by `tick_ingest_applies` / `bar_tick_applies` claims; alert triggers dedupe on `(alert_id, ts)`.
