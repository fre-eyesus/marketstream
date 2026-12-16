import {
  RedisKeys,
  type RedisClient,
} from "@marketstream/redis";
import { DEFAULT_BAR_INTERVAL } from "@marketstream/shared";
import type { OpenBar } from "./bar-aggregator.js";
import { openBarKey } from "./bar-aggregator.js";

export async function saveOpenBar(
  redis: RedisClient,
  bar: OpenBar,
  ttlSec = Number(process.env.OPEN_BAR_TTL_SEC ?? 86_400)
): Promise<void> {
  const key = RedisKeys.openBar(bar.symbol, bar.interval);
  const multi = redis.multi();
  if (ttlSec > 0) {
    multi.set(key, JSON.stringify(bar), "EX", ttlSec);
  } else {
    multi.set(key, JSON.stringify(bar));
  }
  multi.sadd(RedisKeys.openBarIndex(), openBarKey(bar.symbol, bar.interval));
  await multi.exec();
}

export async function clearOpenBar(
  redis: RedisClient,
  symbol: string,
  interval: string = DEFAULT_BAR_INTERVAL
): Promise<void> {
  const key = RedisKeys.openBar(symbol, interval);
  await redis
    .multi()
    .del(key)
    .srem(RedisKeys.openBarIndex(), openBarKey(symbol, interval))
    .exec();
}

export async function loadOpenBars(
  redis: RedisClient
): Promise<Map<string, OpenBar>> {
  const map = new Map<string, OpenBar>();
  const members = await redis.smembers(RedisKeys.openBarIndex());
  if (members.length === 0) return map;

  for (const member of members) {
    const [symbol, interval = DEFAULT_BAR_INTERVAL] = member.split(":");
    if (!symbol) {
      await redis.srem(RedisKeys.openBarIndex(), member);
      continue;
    }
    const raw = await redis.get(RedisKeys.openBar(symbol, interval));
    if (!raw) {
      await redis.srem(RedisKeys.openBarIndex(), member);
      continue;
    }
    try {
      const bar = JSON.parse(raw) as OpenBar;
      map.set(openBarKey(bar.symbol, bar.interval), bar);
    } catch {
      await redis.srem(RedisKeys.openBarIndex(), member);
      await redis.del(RedisKeys.openBar(symbol, interval));
    }
  }
  return map;
}
