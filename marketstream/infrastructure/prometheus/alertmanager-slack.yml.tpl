# Alertmanager Slack receiver — activated when ALERTMANAGER_SLACK_API_URL is set.
# Placeholders substituted by alertmanager-entrypoint.sh:
#   __ALERTMANAGER_SLACK_API_URL__  Slack incoming webhook URL
#   __ALERTMANAGER_SLACK_CHANNEL__  channel (e.g. #marketstream-alerts)
#   __ALERTMANAGER_SLACK_USERNAME__ bot display name
global:
  resolve_timeout: 5m

route:
  receiver: slack
  group_by: [alertname, job]
  group_wait: 10s
  group_interval: 1m
  repeat_interval: 4h

receivers:
  - name: slack
    slack_configs:
      - api_url: "__ALERTMANAGER_SLACK_API_URL__"
        channel: "__ALERTMANAGER_SLACK_CHANNEL__"
        username: "__ALERTMANAGER_SLACK_USERNAME__"
        send_resolved: true
        title: '{{ template "slack.default.title" . }}'
        text: >-
          {{ range .Alerts }}
          *{{ .Labels.alertname }}* {{ .Status }}
          {{ if .Annotations.summary }}{{ .Annotations.summary }}{{ end }}
          {{ if .Annotations.runbook_url }}<{{ .Annotations.runbook_url }}|runbook>{{ end }}
          {{ end }}
        http_config:
          follow_redirects: true

inhibit_rules: []
