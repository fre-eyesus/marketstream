export const DEFAULT_CURRENCY = "USD";

export const DEFAULT_SYMBOLS = [
  "AAPL",
  "MSFT",
  "GOOGL",
  "AMZN",
  "TSLA",
  "NVDA",
  "META",
] as const;

export const DEFAULT_BAR_INTERVAL = "1s" as const;

/**
 * Keep in sync with infrastructure/prometheus/alerts.yml silence_cmd
 * on MarketStreamIngestionRejectSpike and apps/web/src/lib/silence-cmd.ts.
 */
export const REJECT_SPIKE_SILENCE_CMD =
  "pnpm am:silence create --alertname MarketStreamIngestionRejectSpike --duration 30m --comment 'ingest reject drill'";
