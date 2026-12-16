# Alertmanager webhook receiver — activated when ALERTMANAGER_WEBHOOK_URL is set.
# Placeholder __ALERTMANAGER_WEBHOOK_URL__ is substituted by alertmanager-entrypoint.sh.
# Works with Slack incoming webhooks, generic HTTP receivers, or a local sink.
global:
  resolve_timeout: 5m

route:
  receiver: webhook
  group_by: [alertname, job]
  group_wait: 10s
  group_interval: 1m
  repeat_interval: 4h

receivers:
  - name: webhook
    webhook_configs:
      - url: "__ALERTMANAGER_WEBHOOK_URL__"
        send_resolved: true
        http_config:
          follow_redirects: true

inhibit_rules: []
