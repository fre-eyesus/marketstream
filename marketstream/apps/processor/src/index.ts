import { loadConfig } from "@marketstream/config";
import {
  createPool,
  insertBar,
  insertTick,
  mergeLateTickIntoBar,
} from "@marketstream/database";
import {
  createConsumer,
  createKafkaClient,
  createProducer,
  runConsumer,
  sendJson,
  TOPICS,
} from "@marketstream/kafka";
import { createLogger } from "@marketstream/logger";
import { MetricsRegistry, startMetricsServer } from "@marketstream/metrics";
import {
  createRedisClient,
  publishJson,
  RedisChannels,
  RedisKeys,
  type RedisClient,
} from "@marketstream/redis";
import type { Bar, Tick } from "@marketstream/schemas";
import { DEFAULT_BAR_INTERVAL } from "@marketstream/shared";
import {
  applyTick,
  openBarKey,
  selectIdleBars,
  type OpenBar,
} from "./bar-aggregator.js";
import {
  clearOpenBar,
  loadOpenBars,
  saveOpenBar,
} from "./open-bar-store.js";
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

const openBars = new Map<string, OpenBar>();

function toBarEvent(bar: OpenBar): Bar {
  return {
    type: "bar",
    symbol: bar.symbol,
    interval: bar.interval,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    startTs: new Date(bar.startTs).toISOString(),
    endTs: new Date(bar.endTs).toISOString(),
  };
}

async function flushBar(
  bar: OpenBar,
  producer: Awaited<ReturnType<typeof createProducer>>,
  db: ReturnType<typeof createPool>,
  redis: RedisClient
): Promise<void> {
  const event = toBarEvent(bar);
  await insertBar(db, event);
  await sendJson(producer, TOPICS.MARKET_BARS, {
    key: event.symbol,
    value: event,
  });
  await redis.set(
    RedisKeys.lastBar(event.symbol, event.interval),
    JSON.stringify(event)
  );
  await publishJson(redis, RedisChannels.bars, event);
  await clearOpenBar(redis, bar.symbol, bar.interval);
  openBars.delete(openBarKey(bar.symbol, bar.interval));
  barsEmitted.inc({ symbol: event.symbol });
}

async function handleLateTick(
  tick: Tick,
  bucketStartTs: number,
  db: ReturnType<typeof createPool>,
  redis: RedisClient
): Promise<void> {
  const bucketStartIso = new Date(bucketStartTs).toISOString();
  await mergeLateTickIntoBar(db, tick, DEFAULT_BAR_INTERVAL, bucketStartIso);
  const lastRaw = await redis.get(
    RedisKeys.lastBar(tick.symbol, DEFAULT_BAR_INTERVAL)
  );
  let event: Bar;
  if (lastRaw) {
    const last = JSON.parse(lastRaw) as Bar;
    if (
      last.symbol === tick.symbol &&
      last.interval === DEFAULT_BAR_INTERVAL &&
      Date.parse(last.startTs) === bucketStartTs
    ) {
      event = {
        ...last,
        high: Math.max(last.high, tick.price),
        low: Math.min(last.low, tick.price),
        close:
          Date.parse(tick.ts) >= Date.parse(last.endTs) ? tick.price : last.close,
        volume: last.volume + tick.volume,
        endTs:
          Date.parse(tick.ts) >= Date.parse(last.endTs) ? tick.ts : last.endTs,
      };
    } else {
      event = {
        type: "bar",
        symbol: tick.symbol,
        interval: DEFAULT_BAR_INTERVAL,
        open: tick.price,
        high: tick.price,
        low: tick.price,
        close: tick.price,
        volume: tick.volume,
        startTs: bucketStartIso,
        endTs: tick.ts,
      };
    }
  } else {
    event = {
      type: "bar",
      symbol: tick.symbol,
      interval: DEFAULT_BAR_INTERVAL,
      open: tick.price,
      high: tick.price,
      low: tick.price,
      close: tick.price,
      volume: tick.volume,
      startTs: bucketStartIso,
      endTs: tick.ts,
    };
  }
  await redis.set(
    RedisKeys.lastBar(tick.symbol, DEFAULT_BAR_INTERVAL),
    JSON.stringify(event)
  );
  await publishJson(redis, RedisChannels.bars, event);
  lateTicks.inc({ symbol: tick.symbol });
}

async function handleTick(
  tick: Tick,
  producer: Awaited<ReturnType<typeof createProducer>>,
  db: ReturnType<typeof createPool>,
  redis: RedisClient
): Promise<void> {
  await insertTick(db, tick);
  await redis.set(RedisKeys.lastTick(tick.symbol), JSON.stringify(tick));
  await publishJson(redis, RedisChannels.ticks, tick);

  const key = openBarKey(tick.symbol, DEFAULT_BAR_INTERVAL);
  const result = applyTick(openBars.get(key), tick);

  switch (result.kind) {
    case "late":
      await handleLateTick(tick, result.bucketStartTs, db, redis);
      break;
    case "roll":
      await flushBar(result.previous, producer, db, redis);
      openBars.set(key, result.bar);
      await saveOpenBar(redis, result.bar);
      break;
    case "open":
    case "update":
      openBars.set(key, result.bar);
      await saveOpenBar(redis, result.bar);
      break;
  }

  ticksProcessed.inc({ symbol: tick.symbol });
}

async function flushIdleBars(
  producer: Awaited<ReturnType<typeof createProducer>>,
  db: ReturnType<typeof createPool>,
  redis: RedisClient
): Promise<void> {
  const idle = selectIdleBars(
    openBars.values(),
    Date.now(),
    1000,
    config.BAR_IDLE_GRACE_MS
  );
  for (const bar of idle) {
    try {
      await flushBar(bar, producer, db, redis);
    } catch (error) {
      log.error("Idle bar flush failed", {
        symbol: bar.symbol,
        startTs: bar.startTs,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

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

  const restored = await loadOpenBars(redis);
  for (const [key, bar] of restored) {
    openBars.set(key, bar);
  }
  log.info("Restored open bars", { count: openBars.size });

  startMetricsServer(metrics, 9102);
  log.info("Processor started");

  const idleTimer = setInterval(() => {
    void flushIdleBars(producer, db, redis);
  }, config.BAR_IDLE_FLUSH_MS);

  await runConsumer(
    consumer,
    createTickHandler(
      (tick) => handleTick(tick, producer, db, redis),
      (error) => log.warn("Skipping invalid tick", { error: error.message })
    )
  );

  const shutdown = async () => {
    log.info("Shutting down processor");
    clearInterval(idleTimer);
    for (const bar of [...openBars.values()]) {
      await flushBar(bar, producer, db, redis);
    }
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
