# 009 Local Grafana (Platform SLI dashboard)

## Status

Accepted

## Context

Prometheus recording rules expose `marketstream:platform_ready:ratio`,
`marketstream:platform_ready_probe:*`, and `marketstream:scrape_up:ratio`, but
operators still had to paste PromQL into the Prometheus UI. A durable, shared
view for blackbox latency and ready gauges reduces triage friction for the
single-node demo.

## Decision

Ship Compose `grafana` on host port `3005` with file-provisioned Prometheus
datasource and a **MarketStream Platform SLI** dashboard under
`infrastructure/grafana/`. Anonymous Viewer is enabled for local demos; default
admin credentials remain `admin`/`admin` (override via `GRAFANA_ADMIN_*`).

## Consequences

`pnpm infra:up` brings Grafana with Prometheus. No cloud Grafana or SSO.
`smoke:apps` asserts the dashboard JSON references the SLI recording rules.
Long-term retention / remote write remain separate from this local UI.
