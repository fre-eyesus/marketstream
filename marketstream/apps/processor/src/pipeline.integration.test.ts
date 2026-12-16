import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { loadConfig } from "@marketstream/config";
import {
  createPool,
  getRecentBars,
  runMigrations,
  upsertInstrument,
} from "@marketstream/database";
import {
  createKafkaClient,
  createProducer,
  TOPIC_CONFIG,
  TOPICS,
} from "@marketstream/kafka";
import {
  createRedisClient,
  RedisChannels,
  RedisKeys,
  subscribeJson,
} from "@marketstream/redis";
import type { Bar, Tick } from "@marketstream/schemas";
import { DEFAULT_BAR_INTERVAL } from "@marketstream/shared";
import { Kafka } from "kafkajs";
import { openBarKey } from "./bar-aggregator.js";
import { clearOpenBar } from "./open-bar-store.js";
import { createProcessorPipeline } from "./pipeline.js";

const runLive = process.env.RUN_INTEGRATION === "1";

async function ensureTopics(brokers: string[]): Promise<void> {
  const kafka = new Kafka({ clientId: "marketstream-it-admin", brokers });
  const admin = kafka.admin();
  await admin.connect();
  try {
    const existing = new Set(await admin.listTopics());
    const missing = Object.values(TOPICS)
      .filter((topic) => !existing.has(topic))
      .map((topic) => ({
        topic,
        numPartitions: TOPIC_CONFIG[topic].partitions,
        replicationFactor: TOPIC_CONFIG[topic].replicationFactor,
      }));
    if (missing.length > 0) {
      await admin.createTopics({ topics: missing, waitForLeaders: true });
    }
  } finally {
    await admin.disconnect();
  }
}

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | undefined | null | false>,
  timeoutMs = 10_000
): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await fn();
    if (value) return value as T;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test(
  "integration: tick roll persists bar, updates redis, and publishes fan-out",
  { skip: !runLive },
  async () => {
    const config = loadConfig();
    const symbol = `IT${randomUUID().slice(0, 8).toUpperCase()}`;
    const db = createPool(config.DATABASE_URL);
    const redis = createRedisClient(config.REDIS_URL);
    const subscriber = createRedisClient(config.REDIS_URL);
    const publishedBars: Bar[] = [];
    const publishedTicks: Tick[] = [];

    let producer: Awaited<ReturnType<typeof createProducer>> | undefined;

    try {
      await runMigrations(db);
      await ensureTopics(config.kafkaBrokers);
      await upsertInstrument(db, {
        symbol,
        name: "Integration Test",
        exchange: "TEST",
        currency: "USD",
        tickSize: 0.01,
        active: true,
      });

      await subscribeJson(
        subscriber,
        [RedisChannels.ticks, RedisChannels.bars],
        (channel, payload) => {
          if (channel === RedisChannels.ticks) {
            publishedTicks.push(payload as Tick);
          }
          if (channel === RedisChannels.bars) {
            publishedBars.push(payload as Bar);
          }
        }
      );

      const kafka = createKafkaClient({
        brokers: config.kafkaBrokers,
        clientId: `marketstream-it-${symbol}`,
      });
      producer = await createProducer(kafka);

      const pipeline = createProcessorPipeline({
        db,
        redis,
        producer,
        idleGraceMs: 250,
      });

      const tick1: Tick = {
        type: "tick",
        symbol,
        price: 100,
        volume: 10,
        ts: "2026-12-16T10:00:00.100Z",
        source: "integration",
      };
      const tick2: Tick = {
        type: "tick",
        symbol,
        price: 104,
        volume: 5,
        ts: "2026-12-16T10:00:00.800Z",
        source: "integration",
      };
      const tick3: Tick = {
        type: "tick",
        symbol,
        price: 110,
        volume: 7,
        ts: "2026-12-16T10:00:01.050Z",
        source: "integration",
      };

      await pipeline.processTick(tick1);
      await pipeline.processTick(tick2);

      const openRaw = await redis.get(
        RedisKeys.openBar(symbol, DEFAULT_BAR_INTERVAL)
      );
      assert.ok(openRaw, "open bar should be persisted while bucket is active");
      assert.equal(
        pipeline.openBars.get(openBarKey(symbol))?.volume,
        15
      );

      await pipeline.processTick(tick3);

      const bars = await waitFor("persisted rolled bar", async () => {
        const rows = await getRecentBars(db, symbol, DEFAULT_BAR_INTERVAL, 5);
        return rows.find(
          (bar) => bar.startTs === "2026-12-16T10:00:00.000Z"
        );
      });

      assert.equal(bars.open, 100);
      assert.equal(bars.high, 104);
      assert.equal(bars.low, 100);
      assert.equal(bars.close, 104);
      assert.equal(bars.volume, 15);

      const lastBarRaw = await redis.get(
        RedisKeys.lastBar(symbol, DEFAULT_BAR_INTERVAL)
      );
      assert.ok(lastBarRaw);
      const lastBar = JSON.parse(lastBarRaw) as Bar;
      assert.equal(lastBar.close, 104);

      await waitFor("redis tick fan-out", async () =>
        publishedTicks.find((tick) => tick.symbol === symbol && tick.price === 110)
      );
      await waitFor("redis bar fan-out", async () =>
        publishedBars.find(
          (bar) =>
            bar.symbol === symbol && bar.startTs === "2026-12-16T10:00:00.000Z"
        )
      );

      // Restore path: simulate restart with remaining open bar in Redis.
      const restarted = createProcessorPipeline({
        db,
        redis,
        producer,
        idleGraceMs: 250,
      });
      const restoredCount = await restarted.restoreOpenBars();
      assert.ok(restoredCount >= 1);
      const restored = restarted.openBars.get(openBarKey(symbol));
      assert.ok(restored);
      assert.equal(restored.startTs, Date.parse("2026-12-16T10:00:01.000Z"));
      assert.equal(restored.open, 110);

      const idleFlushed = await restarted.flushIdleBars(
        Date.parse("2026-12-16T10:00:02.300Z")
      );
      assert.ok(
        idleFlushed.some((bar) => bar.startTs === "2026-12-16T10:00:01.000Z")
      );
    } finally {
      await clearOpenBar(redis, symbol, DEFAULT_BAR_INTERVAL).catch(() => undefined);
      await db.query(`DELETE FROM bars WHERE symbol = $1`, [symbol]).catch(() => undefined);
      await db.query(`DELETE FROM ticks WHERE symbol = $1`, [symbol]).catch(() => undefined);
      await db
        .query(`DELETE FROM instruments WHERE symbol = $1`, [symbol])
        .catch(() => undefined);
      if (producer) await producer.disconnect().catch(() => undefined);
      subscriber.disconnect();
      redis.disconnect();
      await db.end();
    }
  }
);

test(
  "integration: late tick redelivery does not double volume",
  { skip: !runLive },
  async () => {
    const config = loadConfig();
    const symbol = `LT${randomUUID().slice(0, 8).toUpperCase()}`;
    const db = createPool(config.DATABASE_URL);
    const redis = createRedisClient(config.REDIS_URL);

    let producer: Awaited<ReturnType<typeof createProducer>> | undefined;
    let lateApplied = 0;
    let lateDuplicates = 0;

    try {
      await runMigrations(db);
      await ensureTopics(config.kafkaBrokers);
      await upsertInstrument(db, {
        symbol,
        name: "Late Tick Test",
        exchange: "TEST",
        currency: "USD",
        tickSize: 0.01,
        active: true,
      });

      const kafka = createKafkaClient({
        brokers: config.kafkaBrokers,
        clientId: `marketstream-it-late-${symbol}`,
      });
      producer = await createProducer(kafka);

      const pipeline = createProcessorPipeline({
        db,
        redis,
        producer,
        idleGraceMs: 250,
        onLateTick: () => {
          lateApplied += 1;
        },
        onTickDuplicate: () => {
          lateDuplicates += 1;
        },
      });

      const openTick: Tick = {
        type: "tick",
        symbol,
        price: 100,
        volume: 10,
        ts: "2026-12-16T11:00:00.200Z",
        source: "integration",
      };
      const rollTick: Tick = {
        type: "tick",
        symbol,
        price: 105,
        volume: 2,
        ts: "2026-12-16T11:00:01.100Z",
        source: "integration",
      };
      const lateTick: Tick = {
        type: "tick",
        symbol,
        price: 98,
        volume: 7,
        ts: "2026-12-16T11:00:00.700Z",
        source: "integration",
      };

      await pipeline.processTick(openTick);
      await pipeline.processTick(rollTick);
      await pipeline.processTick(lateTick);
      await pipeline.processTick(lateTick);

      const bar = await waitFor("late-merged bar", async () => {
        const rows = await getRecentBars(db, symbol, DEFAULT_BAR_INTERVAL, 5);
        return rows.find(
          (row) => row.startTs === "2026-12-16T11:00:00.000Z"
        );
      });

      assert.equal(bar.volume, 17);
      assert.equal(bar.low, 98);
      assert.equal(lateApplied, 1);
      assert.equal(lateDuplicates, 1);

      const lastBarRaw = await redis.get(
        RedisKeys.lastBar(symbol, DEFAULT_BAR_INTERVAL)
      );
      assert.ok(lastBarRaw);
      const lastBar = JSON.parse(lastBarRaw) as Bar;
      if (lastBar.startTs === "2026-12-16T11:00:00.000Z") {
        assert.equal(lastBar.volume, 17);
      }
    } finally {
      await clearOpenBar(redis, symbol, DEFAULT_BAR_INTERVAL).catch(() => undefined);
      await db
        .query(`DELETE FROM bar_tick_applies WHERE symbol = $1`, [symbol])
        .catch(() => undefined);
      await db.query(`DELETE FROM bars WHERE symbol = $1`, [symbol]).catch(() => undefined);
      await db.query(`DELETE FROM ticks WHERE symbol = $1`, [symbol]).catch(() => undefined);
      await db
        .query(`DELETE FROM instruments WHERE symbol = $1`, [symbol])
        .catch(() => undefined);
      if (producer) await producer.disconnect().catch(() => undefined);
      redis.disconnect();
      await db.end();
    }
  }
);

test(
  "integration: open-bucket redelivery does not double volume",
  { skip: !runLive },
  async () => {
    const config = loadConfig();
    const symbol = `OB${randomUUID().slice(0, 8).toUpperCase()}`;
    const db = createPool(config.DATABASE_URL);
    const redis = createRedisClient(config.REDIS_URL);

    let producer: Awaited<ReturnType<typeof createProducer>> | undefined;
    let duplicates = 0;

    try {
      await runMigrations(db);
      await ensureTopics(config.kafkaBrokers);
      await upsertInstrument(db, {
        symbol,
        name: "Open Bucket Test",
        exchange: "TEST",
        currency: "USD",
        tickSize: 0.01,
        active: true,
      });

      const kafka = createKafkaClient({
        brokers: config.kafkaBrokers,
        clientId: `marketstream-it-open-${symbol}`,
      });
      producer = await createProducer(kafka);

      const pipeline = createProcessorPipeline({
        db,
        redis,
        producer,
        onTickDuplicate: () => {
          duplicates += 1;
        },
      });

      const tick: Tick = {
        type: "tick",
        symbol,
        price: 50,
        volume: 4,
        ts: "2026-12-16T12:00:00.300Z",
        source: "integration",
      };

      await pipeline.processTick(tick);
      await pipeline.processTick(tick);

      const open = pipeline.openBars.get(openBarKey(symbol));
      assert.ok(open);
      assert.equal(open.volume, 4);
      assert.equal(duplicates, 1);

      const tickCount = await db.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM ticks WHERE symbol = $1`,
        [symbol]
      );
      assert.equal(Number(tickCount.rows[0]?.count ?? 0), 1);

      await pipeline.flushAll();
      const bar = await waitFor("flushed open bar", async () => {
        const rows = await getRecentBars(db, symbol, DEFAULT_BAR_INTERVAL, 5);
        return rows.find(
          (row) => row.startTs === "2026-12-16T12:00:00.000Z"
        );
      });
      assert.equal(bar.volume, 4);
    } finally {
      await clearOpenBar(redis, symbol, DEFAULT_BAR_INTERVAL).catch(() => undefined);
      await db
        .query(`DELETE FROM bar_tick_applies WHERE symbol = $1`, [symbol])
        .catch(() => undefined);
      await db
        .query(`DELETE FROM tick_ingest_applies WHERE symbol = $1`, [symbol])
        .catch(() => undefined);
      await db.query(`DELETE FROM bars WHERE symbol = $1`, [symbol]).catch(() => undefined);
      await db.query(`DELETE FROM ticks WHERE symbol = $1`, [symbol]).catch(() => undefined);
      await db
        .query(`DELETE FROM instruments WHERE symbol = $1`, [symbol])
        .catch(() => undefined);
      if (producer) await producer.disconnect().catch(() => undefined);
      redis.disconnect();
      await db.end();
    }
  }
);

test(
  "integration: dependency outage rejects tick processing",
  { skip: !runLive },
  async () => {
    const config = loadConfig();
    const db = createPool(config.DATABASE_URL);
    const redis = createRedisClient(config.REDIS_URL);
    const kafka = createKafkaClient({
      brokers: config.kafkaBrokers,
      clientId: "marketstream-it-outage",
    });
    const producer = await createProducer(kafka);

    try {
      await runMigrations(db);
      const pipeline = createProcessorPipeline({
        db,
        redis,
        producer,
      });

      // Closing the pool makes the next DB write fail.
      await db.end();

      await assert.rejects(
        pipeline.processTick({
          type: "tick",
          symbol: "OUTAGE",
          price: 1,
          volume: 1,
          ts: "2026-12-16T10:00:00.000Z",
          source: "integration",
        })
      );
    } finally {
      await producer.disconnect().catch(() => undefined);
      redis.disconnect();
    }
  }
);
