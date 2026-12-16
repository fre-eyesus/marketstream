# 008 Local Alertmanager (null receiver + optional webhook)

## Status

Accepted

## Context

Prometheus alert rules were evaluated without a configured Alertmanager, so
firings never surfaced in a dedicated UI and rule wiring could not be
smoke-tested end-to-end. External paging must stay opt-in for the single-node
demo so accidental Slack noise does not hit shared channels.

## Decision

Ship Compose `alertmanager` with a **null receiver by default** and point
Prometheus `alerting.alertmanagers` at `alertmanager:9093`. Operators inspect
firings at `http://localhost:9093`; `smoke:apps` asserts rules load and
Prometheus lists the Alertmanager when both are healthy.

When `ALERTMANAGER_WEBHOOK_URL` is set, the entrypoint
(`infrastructure/docker/alertmanager-entrypoint.sh`) renders
`alertmanager-webhook.yml.tpl` and routes all alerts to that HTTP webhook
(Slack incoming webhook or any compatible sink). Unset keeps the null receiver.

## Consequences

No pages leave the laptop until the env flag is set. Null routing remains the
safe local default; staging/prod set the webhook URL (or replace the template
with Slack/`pagerduty_configs` as needed).
