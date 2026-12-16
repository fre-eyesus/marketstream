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

When `ALERTMANAGER_SLACK_API_URL` is set, the entrypoint renders
`alertmanager-slack.yml.tpl` with native `slack_configs` (channel/username via
`ALERTMANAGER_SLACK_CHANNEL` / `ALERTMANAGER_SLACK_USERNAME`). Otherwise, when
`ALERTMANAGER_WEBHOOK_URL` is set, it renders `alertmanager-webhook.yml.tpl` for
a generic HTTP webhook. Both unset keeps the null receiver.

## Consequences

No pages leave the laptop until a notify env is set. Null routing remains the
safe local default; staging/prod prefer Slack `slack_configs` (or a generic
webhook / `pagerduty_configs` as needed). Staging drills keep the webhook URL
in shell env / a private file outside git — see
`docs/ops-runbook.md#staging-slack-webhook-exercise-no-secrets-in-git`.
