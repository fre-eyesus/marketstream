import { loadConfig } from "@marketstream/config";
import { checkPostgres, createPool } from "@marketstream/database";
import {
  checkKafka,
  createConsumer,
  createKafkaClient,
  createProducer,
  runConsumer,
  TOPICS,
} from "@marketstream/kafka";
import { createLogger } from "@marketstream/logger";
import { MetricsRegistry, startMetricsServer } from "@marketstream/metrics";
import { checkRedis, createRedisClient } from "@marketstream/redis";
import { createProcessorPipeline } from "./pipeline.js";
import { createTickHandler } from "./tick-handler.js";

const config = loadConfig();
const log = createLogger({ service: "processor", level: config.LOG_LEVEL });
const metrics = new MetricsRegistry();
const ticksProcessed = metrics.counter(
  "marketstream_processor_ticks_total",
  "Ticks processed"
);
const barsEmitted = metrics.counter(
  "marketstream_processor_bars_total",
  "Bars emitted"
);
const lateTicks = metrics.counter(
  "marketstream_processor_late_ticks_total",
  "Late ticks merged into closed bars"
);
const tickDuplicates = metrics.counter(
  "marketstream_processor_tick_duplicates_total",
  "Tick redeliveries skipped after bar-apply claim"
);
const openBarsGauge = metrics.gauge(
  "marketstream_processor_open_bars",
  "Open bars currently held in processor memory"
);

async function main(): Promise<void> {
  if (config.dotenvPath) {
    log.info("Loaded environment file", { path: config.dotenvPath });
  }

  const db = createPool(config.DATABASE_URL);
  const redis = createRedisClient(config.REDIS_URL);
  const kafka = createKafkaClient({
    brokers: config.kafkaBrokers,
    clientId: "marketstream-processor",
  });
  const producer = await createProducer(kafka);
  const consumer = await createConsumer(kafka, {
    groupId: "marketstream-processor",
    topics: [TOPICS.MARKET_TICKS],
  });

  const pipeline = createProcessorPipeline({
    db,
    redis,
    producer,
    idleGraceMs: config.BAR_IDLE_GRACE_MS,
    onBarEmitted: (bar) => barsEmitted.inc({ symbol: bar.symbol }),
    onLateTick: (tick) => lateTicks.inc({ symbol: tick.symbol }),
    onTickDuplicate: (tick) => tickDuplicates.inc({ symbol: tick.symbol }),
    onTickProcessed: (tick) => {
      ticksProcessed.inc({ symbol: tick.symbol });
      openBarsGauge.set({}, pipeline.openBars.size);
    },
  });

  const restored = await pipeline.restoreOpenBars();
  openBarsGauge.set({}, pipeline.openBars.size);
  log.info("Restored open bars", { count: restored });

  startMetricsServer(metrics, 9102, {
    service: "processor",
    probes: [
      { name: "postgres", check: () => checkPostgres(db) },
      { name: "redis", check: () => checkRedis(redis) },
      {
        name: "kafka",
        check: () =>
          checkKafka({
            brokers: config.kafkaBrokers,
            clientId: "marketstream-processor-ready",
          }),
      },
    ],
    healthExtras: () => ({ openBars: pipeline.openBars.size }),
  });
  log.info("Processor started");

  const idleTimer = setInterval(() => {
    void pipeline
      .flushIdleBars()
      .then(() => {
        openBarsGauge.set({}, pipeline.openBars.size);
      })
      .catch((error) => {
        log.error("Idle bar flush failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }, config.BAR_IDLE_FLUSH_MS);

  await runConsumer(
    consumer,
    createTickHandler(
      (tick) => pipeline.processTick(tick),
      (error) => log.warn("Skipping invalid tick", { error: error.message })
    )
  );

  const shutdown = async () => {
    log.info("Shutting down processor");
    clearInterval(idleTimer);
    await pipeline.flushAll();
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
  log.error("Processor failed to start", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
