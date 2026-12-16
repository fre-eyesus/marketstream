# Security

## Reporting

Email security concerns to the repository maintainer. Do not open public issues for active vulnerabilities.

## Scope notes (MVP)

- Auth is email-only demo sessions (opaque Redis tokens), not production IAM.
- Compose defaults use known local credentials for Postgres.
- Treat `/platform/ready` and metrics ports as internal in real deployments.

## Hardening already present

- Per-IP rate limits on ingestion and mutating API routes
- Optional ingestion `INGESTION_API_KEY` (`X-API-Key` / Bearer) and `INGESTION_IP_ALLOWLIST` (both off by default)
- JSON body size caps
- Owner-scoped alert CRUD
- Sliding session TTL with logout / logout-all

## Secrets hygiene

- Do not commit Slack webhook URLs, Prometheus remote_write tokens, or `INGESTION_API_KEY` values.
- Prefer shell exports / files outside the repo (`PROMETHEUS_REMOTE_WRITE_FILE`, staging Slack drill in `marketstream/docs/ops-runbook.md`).
- Staging Slack paging drills stay **out of git**: export a staging-only
  `ALERTMANAGER_SLACK_API_URL` (or `ALERTMANAGER_WEBHOOK_URL`) in the shell,
  run `pnpm infra:up`, then `SMOKE_REQUIRE_AM_WEBHOOK=1 pnpm smoke:apps`.
  Never paste the URL into `.env.example`, Compose overlays, ADRs, chat logs,
  or PR descriptions; rotate after oral sharing.
- Alertmanager silence drills (`pnpm am:silence` / `pnpm drill:am-silence`) need
  no Slack secrets — prefer them for mute hygiene.
- Validate gate docs without printing secrets: `pnpm smoke:ingest-gate`.
- Live gate-on drill with a disposable shell key: `pnpm drill:ingest-gate` (never commits the key).
- Nightly CI uses `DRILL_SKIP_SIMULATOR=1` and the same disposable-key path; keys stay in the job env only.
  Nightly also runs `drill:am-silence` against ephemeral Alertmanager (no Slack URL).
