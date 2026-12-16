# Security

## Reporting

Email security concerns to the repository maintainer. Do not open public issues for active vulnerabilities.

## Scope notes (MVP)

- Auth is email-only demo sessions (opaque Redis tokens), not production IAM.
- Compose defaults use known local credentials for Postgres.
- Treat `/platform/ready` and metrics ports as internal in real deployments.

## Hardening already present

- Per-IP rate limits on ingestion and mutating API routes
- JSON body size caps
- Owner-scoped alert CRUD
- Sliding session TTL with logout / logout-all
