# 005 At-least-once delivery

## Status

Accepted

## Context

Exactly-once end-to-end across Kafka, DB, and Redis is complex for an MVP.

## Decision

Use at-least-once processing with idempotent bar upserts on `(symbol, interval, start_ts)`.

## Consequences

Duplicate rows may still land in the ticks table; bar volume is protected by `bar_tick_applies` claims for open and late paths; alert triggers dedupe on `(alert_id, ts)`.
