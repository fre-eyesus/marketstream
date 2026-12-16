# 008 Local Alertmanager (null receiver)

## Status

Accepted

## Context

Prometheus alert rules were evaluated without a configured Alertmanager, so
firings never surfaced in a dedicated UI and rule wiring could not be
smoke-tested end-to-end. External paging (Slack/PagerDuty) is out of scope for
the single-node demo.

## Decision

Ship Compose `alertmanager` with a **null receiver** and point Prometheus
`alerting.alertmanagers` at `alertmanager:9093`. Operators inspect firings at
`http://localhost:9093`; `smoke:apps` asserts rules load and Prometheus lists
the Alertmanager when both are healthy.

## Consequences

No pages leave the laptop until a real receiver is configured. Null routing is
intentional for local/demo safety; production deploys must replace it.
