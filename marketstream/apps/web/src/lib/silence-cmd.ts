/**
 * Keep in sync with:
 * - infrastructure/prometheus/alerts.yml (MarketStreamIngestionRejectSpike silence_cmd)
 * - packages/shared REJECT_SPIKE_SILENCE_CMD (also exposed on GET /meta)
 * smoke-apps.sh asserts these surfaces match.
 */
export const REJECT_SPIKE_SILENCE_CMD =
  "pnpm am:silence create --alertname MarketStreamIngestionRejectSpike --duration 30m --comment 'ingest reject drill'";
