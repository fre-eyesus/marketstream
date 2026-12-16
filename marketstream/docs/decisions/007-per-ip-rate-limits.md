# 007 Per-IP rate limits

## Status

Accepted

## Context

Demo and local deployments expose ingestion and API without an edge gateway.
A runaway client (or misconfigured simulator) can flood Kafka or the API event
loop.

## Decision

Apply fixed-window per-IP rate limits in-process:

- Ingestion `POST /ticks` → `INGESTION_RATE_LIMIT_PER_SEC` (default 200)
- API mutating methods → `API_RATE_LIMIT_PER_SEC` (default 50)

Shared helper: `createFixedWindowRateLimiter` in `@marketstream/shared`.

## Consequences

Legitimate high-throughput benchmarks must raise or disable the limit. Limits
are not a substitute for an edge WAF or authenticated quotas in production.
