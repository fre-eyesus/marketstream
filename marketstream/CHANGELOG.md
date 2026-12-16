# Changelog

## 0.1.0

### Pipeline
- Durable open bars in Redis with idle flush and late-tick merge
- Tick ingest + bar apply claims to survive Kafka redelivery without double volume
- Alert trigger dedupe on `(alert_id, ts)`

### Product
- Auth-lite email sessions with sliding TTL and owner-scoped alerts
- Dashboard: live WS, bars, tick history, platform ready status
- API: `/ready`, `/platform/ready`, `/meta`, `/ticks/:symbol`

### Ops
- Compose `--profile apps` with bootstrap + service images
- GHCR publish workflow; CI integration job on master
- Ingestion CORS, body size limits, per-IP rate limit
- `pnpm smoke` / `make smoke` operator checks
- Prometheus alert rules; API `X-Request-Id` correlation
