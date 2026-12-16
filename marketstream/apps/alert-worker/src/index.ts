import { loadConfig } from "@marketstream/config";
import {
  checkPostgres,
  createPool,
  insertAlertTrigger,
  listAlertRules,
} from "@marketstream/database";
import {
  checkKafka,
  createConsumer,
  createKafkaClient,
  createProducer,
  parseJsonMessage,
  runConsumer,
  sendJson,
  TOPICS,
} from "@marketstream/kafka";
import { createLogger } from "@marketstream/logger";
import { MetricsRegistry, startMetricsServer } from "@marketstream/metrics";
import {
  checkRedis,
  createRedisClient,
  publishJson,
  RedisChannels,
  RedisKeys,
  type RedisClient,
} from "@marketstream/redis";
import type { AlertRule, AlertTriggered, Tick } from "@marketstream/schemas";
import { TickSchema } from "@marketstream/schemas";
import { shouldTrigger } from "./alert-evaluator.js";

const config = loadConfig();
const log = createLogger({ service: "alert-worker", level: config.LOG_LEVEL });
const metrics = new MetricsRegistry();
const alertsFired = metrics.counter(
  "marketstream_alerts_triggered_total",
  "Alerts triggered"
);
const alertDuplicates = metrics.counter(
  "marketstream_alerts_duplicate_total",
  "Alert trigger inserts skipped as duplicates"
);

/** In-memory cache; Redis is source of truth across restarts. */
const lastPrices = new Map<string, number>();

async function loadRules(
  db: ReturnType<typeof createPool>,
  redis: RedisClient
): Promise<AlertRule[]> {
  const cached = await redis.get(RedisKeys.alertRules());
  if (cached) return JSON.parse(cached) as AlertRule[];
  const rules = await listAlertRules(db);
  await redis.set(RedisKeys.alertRules(), JSON.stringify(rules));
  return rules;
}

async function getPreviousPrice(
  redis: RedisClient,
  symbol: string
): Promise<number | undefined> {
  if (lastPrices.has(symbol)) return lastPrices.get(symbol);
  const raw = await redis.get(RedisKeys.alertLastPrice(symbol));
  if (raw === null) return undefined;
  const value = Number(raw);
  if (Number.isNaN(value)) return undefined;
  lastPrices.set(symbol, value);
  return value;
}

async function commitPreviousPrice(
  redis: RedisClient,
  symbol: string,
  price: number
): Promise<void> {
  const ttlSec = Number(process.env.ALERT_LAST_PRICE_TTL_SEC ?? 86_400);
  if (ttlSec > 0) {
    await redis.set(RedisKeys.alertLastPrice(symbol), String(price), "EX", ttlSec);
  } else {
    await redis.set(RedisKeys.alertLastPrice(symbol), String(price));
  }
  lastPrices.set(symbol, price);
}

async function emitAlert(
  event: AlertTriggered,
  db: ReturnType<typeof createPool>,
  producer: Awaited<ReturnType<typeof createProducer>>,
  redis: RedisClient
): Promise<void> {
  const inserted = await insertAlertTrigger(db, {
    alertId: event.alertId,
    userId: event.userId,
    symbol: event.symbol,
    condition: event.condition,
    threshold: event.threshold,
    price: event.price,
    ts: event.ts,
  });
  if (!inserted) {
    alertDuplicates.inc({ symbol: event.symbol });
    log.debug("Skipping duplicate alert trigger", {
      alertId: event.alertId,
      ts: event.ts,
    });
    return;
  }
  await sendJson(producer, TOPICS.ALERTS, {
    key: event.symbol,
    value: event,
  });
  await publishJson(redis, RedisChannels.alerts, event);
  alertsFired.inc({ symbol: event.symbol, condition: event.condition });
  log.info("Alert triggered", {
    alertId: event.alertId,
    symbol: event.symbol,
    price: event.price,
    threshold: event.threshold,
  });
}

async function main(): Promise<void> {
  if (config.dotenvPath) {
    log.info("Loaded environment file", { path: config.dotenvPath });
  }

  const db = createPool(config.DATABASE_URL);
  const redis = createRedisClient(config.REDIS_URL);
  const kafka = createKafkaClient({
    brokers: config.kafkaBrokers,
    clientId: "marketstream-alert-worker",
  });
  const producer = await createProducer(kafka);
  const consumer = await createConsumer(kafka, {
    groupId: "marketstream-alert-worker",
    topics: [TOPICS.MARKET_TICKS],
  });

  startMetricsServer(metrics, 9105, {
    service: "alert-worker",
    probes: [
      { name: "postgres", check: () => checkPostgres(db) },
      { name: "redis", check: () => checkRedis(redis) },
      {
        name: "kafka",
        check: () =>
          checkKafka({
            brokers: config.kafkaBrokers,
            clientId: "marketstream-alert-worker-ready",
          }),
      },
    ],
  });
  log.info("Alert worker started");

  const refreshMs = Number(process.env.ALERT_RULES_REFRESH_MS ?? 15_000);
  const refreshTimer = setInterval(() => {
    void (async () => {
      try {
        const rules = await listAlertRules(db);
        await redis.set(RedisKeys.alertRules(), JSON.stringify(rules));
        log.debug("Refreshed alert rules cache", { count: rules.length });
      } catch (error) {
        log.warn("Alert rules refresh failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  }, refreshMs);

  await runConsumer(consumer, async (payload) => {
    const raw = parseJsonMessage<unknown>(payload);
    if (!raw) return;

    let tick: Tick;
    try {
      tick = TickSchema.parse(raw);
    } catch {
      return;
    }

    const rules = (await loadRules(db, redis)).filter(
      (rule) => rule.active && rule.symbol === tick.symbol
    );
    const previous = await getPreviousPrice(redis, tick.symbol);

    const toEmit: AlertTriggered[] = [];
    for (const rule of rules) {
      if (!shouldTrigger(rule, tick.price, previous)) continue;
      toEmit.push({
        type: "alert.triggered",
        alertId: rule.id,
        userId: rule.userId,
        symbol: rule.symbol,
        condition: rule.condition,
        threshold: rule.threshold,
        price: tick.price,
        ts: tick.ts,
      });
    }

    // Emit all matching alerts before advancing edge state. If any emit throws,
    // previous price stays put so Kafka retry can re-evaluate the edge.
    // DB insert is claim-deduped on (alert_id, ts), so successful emits are not
    // double-written on retry (Kafka/Redis fan-out may still duplicate).
    for (const event of toEmit) {
      await emitAlert(event, db, producer, redis);
    }
    await commitPreviousPrice(redis, tick.symbol, tick.price);
  });

  const shutdown = async () => {
    log.info("Shutting down alert worker");
    clearInterval(refreshTimer);
    await consumer.disconnect();
    await producer.disconnect();
    await db.end();
    redis.disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  log.error("Alert worker failed to start", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
