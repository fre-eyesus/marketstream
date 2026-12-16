import {
  claimBarTickApply,
  insertBar,
  insertTick,
  mergeLateTickIntoBar,
  releaseBarTickApply,
  type DbPool,
} from "@marketstream/database";
import type { Producer } from "kafkajs";
import { sendJson, TOPICS } from "@marketstream/kafka";
import {
  publishJson,
  RedisChannels,
  RedisKeys,
  type RedisClient,
} from "@marketstream/redis";
import type { Bar, Tick } from "@marketstream/schemas";
import { DEFAULT_BAR_INTERVAL } from "@marketstream/shared";
import {
  applyTick,
  bucketStartMs,
  openBarKey,
  selectIdleBars,
  type OpenBar,
} from "./bar-aggregator.js";
import {
  clearOpenBar,
  loadOpenBars,
  saveOpenBar,
} from "./open-bar-store.js";

export interface ProcessorPipelineOptions {
  db: DbPool;
  redis: RedisClient;
  producer: Producer;
  idleGraceMs?: number;
  onBarEmitted?: (bar: Bar) => void;
  onLateTick?: (tick: Tick) => void;
  onTickDuplicate?: (tick: Tick) => void;
  onTickProcessed?: (tick: Tick) => void;
}

export interface ProcessorPipeline {
  openBars: Map<string, OpenBar>;
  restoreOpenBars: () => Promise<number>;
  processTick: (tick: Tick) => Promise<void>;
  flushIdleBars: (nowMs?: number) => Promise<Bar[]>;
  flushAll: () => Promise<Bar[]>;
}

async function setWithOptionalTtl(
  redis: RedisClient,
  key: string,
  value: string,
  ttlSec: number
): Promise<void> {
  if (ttlSec > 0) {
    await redis.set(key, value, "EX", ttlSec);
  } else {
    await redis.set(key, value);
  }
}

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

export function createProcessorPipeline(
  options: ProcessorPipelineOptions
): ProcessorPipeline {
  const {
    db,
    redis,
    producer,
    idleGraceMs = 250,
    onBarEmitted,
    onLateTick,
    onTickDuplicate,
    onTickProcessed,
  } = options;
  const openBars = new Map<string, OpenBar>();
  const lastTickTtlSec = Number(process.env.LAST_TICK_TTL_SEC ?? 86_400);
  const lastBarTtlSec = Number(process.env.LAST_BAR_TTL_SEC ?? 86_400);

  async function flushBar(bar: OpenBar): Promise<Bar> {
    const event = toBarEvent(bar);
    await insertBar(db, event);
    await sendJson(producer, TOPICS.MARKET_BARS, {
      key: event.symbol,
      value: event,
    });
    await setWithOptionalTtl(
      redis,
      RedisKeys.lastBar(event.symbol, event.interval),
      JSON.stringify(event),
      lastBarTtlSec
    );
    await publishJson(redis, RedisChannels.bars, event);
    await clearOpenBar(redis, bar.symbol, bar.interval);
    openBars.delete(openBarKey(bar.symbol, bar.interval));
    onBarEmitted?.(event);
    return event;
  }

  async function handleLateTick(
    tick: Tick,
    bucketStartTs: number
  ): Promise<void> {
    const bucketStartIso = new Date(bucketStartTs).toISOString();
    await mergeLateTickIntoBar(
      db,
      tick,
      DEFAULT_BAR_INTERVAL,
      bucketStartIso
    );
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
            Date.parse(tick.ts) >= Date.parse(last.endTs)
              ? tick.price
              : last.close,
          volume: last.volume + tick.volume,
          endTs:
            Date.parse(tick.ts) >= Date.parse(last.endTs)
              ? tick.ts
              : last.endTs,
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
    await setWithOptionalTtl(
      redis,
      RedisKeys.lastBar(tick.symbol, DEFAULT_BAR_INTERVAL),
      JSON.stringify(event),
      lastBarTtlSec
    );
    await publishJson(redis, RedisChannels.bars, event);
    onLateTick?.(tick);
  }

  return {
    openBars,
    async restoreOpenBars() {
      const restored = await loadOpenBars(redis);
      openBars.clear();
      for (const [key, bar] of restored) {
        openBars.set(key, bar);
      }
      return openBars.size;
    },
    async processTick(tick: Tick) {
      await insertTick(db, tick);
      await setWithOptionalTtl(
        redis,
        RedisKeys.lastTick(tick.symbol),
        JSON.stringify(tick),
        lastTickTtlSec
      );
      await publishJson(redis, RedisChannels.ticks, tick);

      const tsMs = Date.parse(tick.ts);
      const bucketStartIso = new Date(bucketStartMs(tsMs)).toISOString();
      let claimed = false;
      try {
        claimed = await claimBarTickApply(
          db,
          tick,
          DEFAULT_BAR_INTERVAL,
          bucketStartIso
        );
        if (!claimed) {
          onTickDuplicate?.(tick);
          onTickProcessed?.(tick);
          return;
        }

        const key = openBarKey(tick.symbol, DEFAULT_BAR_INTERVAL);
        const result = applyTick(openBars.get(key), tick);

        switch (result.kind) {
          case "late":
            await handleLateTick(tick, result.bucketStartTs);
            break;
          case "roll":
            await flushBar(result.previous);
            openBars.set(key, result.bar);
            await saveOpenBar(redis, result.bar);
            break;
          case "open":
          case "update":
            openBars.set(key, result.bar);
            await saveOpenBar(redis, result.bar);
            break;
        }
      } catch (error) {
        if (claimed) {
          await releaseBarTickApply(db, tick).catch(() => undefined);
        }
        throw error;
      }

      onTickProcessed?.(tick);
    },
    async flushIdleBars(nowMs = Date.now()) {
      const idle = selectIdleBars(openBars.values(), nowMs, 1000, idleGraceMs);
      const flushed: Bar[] = [];
      for (const bar of idle) {
        flushed.push(await flushBar(bar));
      }
      return flushed;
    },
    async flushAll() {
      const flushed: Bar[] = [];
      for (const bar of [...openBars.values()]) {
        flushed.push(await flushBar(bar));
      }
      return flushed;
    },
  };
}
