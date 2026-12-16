import { Redis } from "ioredis";

export type RedisClient = Redis;

export function createRedisClient(url: string): RedisClient {
  return new Redis(url, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: false,
  });
}

export async function checkRedis(redis: RedisClient): Promise<void> {
  const pong = await redis.ping();
  if (pong !== "PONG") {
    throw new Error(`Unexpected Redis PING response: ${String(pong)}`);
  }
}
