import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { loadConfig } from "@marketstream/config";
import {
  createPool,
  getRecentBars,
  runMigrations,
  upsertInstrument,
} from "@marketstream/database";
import { TOPIC_CONFIG, TOPICS } from "@marketstream/kafka";
import {
  createRedisClient,
  RedisChannels,
  subscribeJson,
} from "@marketstream/redis";
import type { Bar, Tick } from "@marketstream/schemas";
import { Kafka } from "kafkajs";

const runLive = process.env.RUN_INTEGRATION === "1";
const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../.."
);

async function ensureTopics(brokers: string[]): Promise<void> {
  const kafka = new Kafka({ clientId: "marketstream-e2e-admin", brokers });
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
  timeoutMs = 25_000
): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await fn();
    if (value) return value as T;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function startService(filter: string, env: NodeJS.ProcessEnv): ChildProcess {
  return spawn("pnpm", ["--filter", filter, "start"], {
    cwd: rootDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function stopService(child: ChildProcess | undefined): void {
  if (!child?.pid) return;
  child.kill("SIGTERM");
  setTimeout(() => {
    if (!child.killed) child.kill("SIGKILL");
  }, 2000).unref();
}

test(
  "e2e: HTTP ingestion through processor reaches Redis bar fan-out",
  { skip: !runLive },
  async () => {
    const base = loadConfig();
    const symbol = `E2E${randomUUID().slice(0, 6).toUpperCase()}`;
    const ingestionPort = 3103;

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      INGESTION_PORT: String(ingestionPort),
      BAR_IDLE_FLUSH_MS: "200",
      BAR_IDLE_GRACE_MS: "50",
    };

    const db = createPool(base.DATABASE_URL);
    const redis = createRedisClient(base.REDIS_URL);
    const subscriber = createRedisClient(base.REDIS_URL);
    const bars: Bar[] = [];
    const ticks: Tick[] = [];

    let ingestion: ChildProcess | undefined;
    let processor: ChildProcess | undefined;

    try {
      await runMigrations(db);
      await ensureTopics(base.kafkaBrokers);
      await upsertInstrument(db, {
        symbol,
        name: "E2E Instrument",
        exchange: "TEST",
        currency: "USD",
        tickSize: 0.01,
        active: true,
      });

      await subscribeJson(
        subscriber,
        [RedisChannels.ticks, RedisChannels.bars],
        (channel, payload) => {
          if (
            channel === RedisChannels.ticks &&
            (payload as Tick).symbol === symbol
          ) {
            ticks.push(payload as Tick);
          }
          if (
            channel === RedisChannels.bars &&
            (payload as Bar).symbol === symbol
          ) {
            bars.push(payload as Bar);
          }
        }
      );

      processor = startService("@marketstream/processor", env);
      ingestion = startService("@marketstream/ingestion", env);

      await waitFor("ingestion health", async () => {
        try {
          const res = await fetch(`http://127.0.0.1:${ingestionPort}/health`);
          return res.ok;
        } catch {
          return false;
        }
      });

      await waitFor("processor metrics", async () => {
        try {
          const res = await fetch("http://127.0.0.1:9102/metrics");
          return res.ok;
        } catch {
          return false;
        }
      });

      // Allow Kafka consumer group join.
      await new Promise((resolve) => setTimeout(resolve, 1500));

      const bucket0 = "2026-12-16T12:00:00.000Z";
      const tickPayloads: Tick[] = [
        {
          type: "tick",
          symbol,
          price: 50,
          volume: 1,
          ts: "2026-12-16T12:00:00.100Z",
          source: "e2e",
        },
        {
          type: "tick",
          symbol,
          price: 55,
          volume: 2,
          ts: "2026-12-16T12:00:00.700Z",
          source: "e2e",
        },
        {
          type: "tick",
          symbol,
          price: 60,
          volume: 3,
          ts: "2026-12-16T12:00:01.100Z",
          source: "e2e",
        },
      ];

      for (const tick of tickPayloads) {
        const res = await fetch(`http://127.0.0.1:${ingestionPort}/ticks`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(tick),
        });
        assert.equal(res.status, 202, await res.text());
      }

      await waitFor("redis tick fan-out", async () =>
        ticks.find((t) => t.price === 60)
      );

      const rolled = await waitFor("redis bar fan-out", async () =>
        bars.find((b) => b.startTs === bucket0)
      );
      assert.equal(rolled.open, 50);
      assert.equal(rolled.high, 55);
      assert.equal(rolled.close, 55);
      assert.equal(rolled.volume, 3);

      const dbBar = await waitFor("db bar", async () => {
        const rows = await getRecentBars(db, symbol, "1s", 5);
        return rows.find((b) => b.startTs === bucket0);
      });
      assert.equal(dbBar.volume, 3);
    } finally {
      stopService(ingestion);
      stopService(processor);
      await db
        .query(`DELETE FROM bars WHERE symbol = $1`, [symbol])
        .catch(() => undefined);
      await db
        .query(`DELETE FROM ticks WHERE symbol = $1`, [symbol])
        .catch(() => undefined);
      await db
        .query(`DELETE FROM instruments WHERE symbol = $1`, [symbol])
        .catch(() => undefined);
      subscriber.disconnect();
      redis.disconnect();
      await db.end();
    }
  }
);
