import { Redis } from "ioredis";

export type RedisClient = Redis;

export function createRedisClient(url: string): RedisClient {
  return new Redis(url, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: false,
  });
}

/** True when a Redis PING payload means success (including subscriber-mode arrays). */
export function isRedisPong(pong: unknown): boolean {
  if (typeof pong === "string") {
    return pong.toUpperCase() === "PONG";
  }
  // In subscriber mode ioredis may return ["pong", ""] which String()'s to "pong,".
  if (Array.isArray(pong) && typeof pong[0] === "string") {
    return pong[0].toUpperCase() === "PONG";
  }
  return false;
}

export async function checkRedis(redis: RedisClient): Promise<void> {
  const pong = await redis.ping();
  if (!isRedisPong(pong)) {
    throw new Error(`Unexpected Redis PING response: ${String(pong)}`);
  }
}
