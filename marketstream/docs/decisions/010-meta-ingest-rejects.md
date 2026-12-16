# 010 CORS-free ingest reject totals via API `/meta`

## Status

Accepted

## Context

The dashboard needs a reject-reason breakdown for operators. Polling ingestion
`GET /health` works when the browser can reach `:3003`, but CORS and network
topology make that fragile (and doubles the surface the UI depends on).
Prometheus already scrapes `marketstream_ingestion_ticks_rejected_total`.

## Decision

When `PROMETHEUS_URL` is set, API `GET /meta` optionally queries Prometheus for
`max by (reason) (marketstream_ingestion_ticks_rejected_total)` and returns
`ingestRejectsByReason` / `ingestRejectsSource` / `ingestRejectsScrapedAt`.
Compose defaults `PROMETHEUS_URL=http://prometheus:9090`. Empty URL disables the
scrape. The dashboard prefers `/meta` and falls back to ingestion `/health`.

## Consequences

- Browser stays on the API origin (CORS-free).
- Totals follow Prometheus scrape lag, not process-local counters.
- Host-process API must set `PROMETHEUS_URL=http://localhost:9090` explicitly.
- Scrape failures omit the reject fields; `prometheusUrlConfigured` still reports intent.
