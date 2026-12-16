# 005 At-least-once delivery

## Status

Accepted

## Context

Exactly-once end-to-end across Kafka, DB, and Redis is complex for an MVP.

## Decision

Use at-least-once processing with idempotent bar upserts on `(symbol, interval, start_ts)`.

## Consequences

Duplicate ticks may be written into the ticks table; closed-bar late merges claim a tick key so volume does not double; open-bar state can still inflate under redelivery before flush; alert triggers dedupe on `(alert_id, ts)`.
