import { z } from "zod";
import { loadDotEnv } from "./dotenv.js";

const EnvSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  DATABASE_URL: z
    .string()
    .default("postgresql://marketstream:marketstream@localhost:5432/marketstream"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  KAFKA_BROKERS: z.string().default("localhost:19092"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("debug"),
  API_PORT: z.coerce.number().int().positive().default(3001),
  WEBSOCKET_PORT: z.coerce.number().int().positive().default(3002),
  METRICS_PORT: z.coerce.number().int().positive().default(9100),
  INGESTION_PORT: z.coerce.number().int().positive().default(3003),
  /** How often to scan for idle open bars (ms). */
  BAR_IDLE_FLUSH_MS: z.coerce.number().int().positive().default(500),
  /**
   * Flush an open 1s bar this many ms after the bucket ends with no new ticks.
   * Default 250ms grace after the 1s window.
   */
  BAR_IDLE_GRACE_MS: z.coerce.number().int().nonnegative().default(250),
  /** Auth-lite bearer token TTL in seconds (default 24h). */
  AUTH_TOKEN_TTL_SEC: z.coerce.number().int().positive().default(86_400),
  /**
   * Max concurrent Redis sessions per user. On login, stale index members are
   * pruned then lowest-TTL (least-recently touched) sessions are evicted so
   * demo/smoke multi-login cannot inflate `activeSessions` unbounded.
   */
  AUTH_MAX_SESSIONS_PER_USER: z.coerce.number().int().positive().default(8),
  /**
   * Comma-separated platform ready targets: `name=url` or bare URL.
   * Example: `ingestion=http://localhost:3003/ready,processor=http://localhost:9102/ready`
   */
  PLATFORM_READY_URLS: z.string().default(""),
  /**
   * Seconds after API process start during which failed `/platform/ready`
   * checks do not publish `marketstream_platform_ready=0` or failure counters
   * (avoids cold-start alert noise before deps finish booting).
   */
  PLATFORM_READY_COLD_START_GRACE_SEC: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(120),
  /** Max tick posts per client IP per second (0 disables). */
  INGESTION_RATE_LIMIT_PER_SEC: z.coerce.number().int().nonnegative().default(200),
  /**
   * Optional shared secret for POST /ticks. Empty disables the gate.
   * Clients send `X-API-Key` or `Authorization: Bearer <key>`.
   */
  INGESTION_API_KEY: z.string().default(""),
  /**
   * Optional comma-separated client IP allowlist for POST /ticks.
   * Empty disables. Matches first X-Forwarded-For hop or socket address.
   */
  INGESTION_IP_ALLOWLIST: z.string().default(""),
  /** Redis TTL for open-bar keys (seconds). 0 disables expiry. */
  OPEN_BAR_TTL_SEC: z.coerce.number().int().nonnegative().default(86_400),
  /** Redis TTL for alert last-price edge state (seconds). 0 disables expiry. */
  ALERT_LAST_PRICE_TTL_SEC: z.coerce.number().int().nonnegative().default(86_400),
  /** Redis TTL for last-tick cache keys (seconds). 0 disables expiry. */
  LAST_TICK_TTL_SEC: z.coerce.number().int().nonnegative().default(86_400),
  /** Redis TTL for last-bar cache keys (seconds). 0 disables expiry. */
  LAST_BAR_TTL_SEC: z.coerce.number().int().nonnegative().default(86_400),
  /** Max API mutating requests per client IP per second (0 disables). */
  API_RATE_LIMIT_PER_SEC: z.coerce.number().int().nonnegative().default(50),
  /**
   * Optional Prometheus base URL for enriching GET /meta with ingest reject
   * totals (CORS-free for the dashboard). Empty disables the scrape.
   * Compose default: http://prometheus:9090
   */
  PROMETHEUS_URL: z.string().default(""),
});

export type AppConfig = z.infer<typeof EnvSchema> & {
  kafkaBrokers: string[];
  dotenvPath: string | null;
  platformReadyUrls: string;
};

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  options?: { loadEnvFile?: boolean; cwd?: string }
): AppConfig {
  const shouldLoadFile = options?.loadEnvFile ?? env === process.env;
  const dotenvPath = shouldLoadFile
    ? loadDotEnv(options?.cwd ? { cwd: options.cwd } : undefined)
    : null;

  const parsed = EnvSchema.parse(env);
  return {
    ...parsed,
    kafkaBrokers: parsed.KAFKA_BROKERS.split(",")
      .map((b) => b.trim())
      .filter(Boolean),
    dotenvPath,
    platformReadyUrls: parsed.PLATFORM_READY_URLS,
  };
}

export { loadDotEnv };
