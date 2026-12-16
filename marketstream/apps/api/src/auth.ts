import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { RedisClient } from "@marketstream/redis";
import { RedisKeys } from "@marketstream/redis";
import type { User } from "@marketstream/schemas";

export type SessionRecord = {
  userId: string;
  email: string;
  displayName: string;
  createdAt: string;
};

export function createToken(): string {
  return randomBytes(32).toString("base64url");
}

export function readBearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const [scheme, token] = header.split(" ");
  if (!scheme || scheme.toLowerCase() !== "bearer" || !token) return null;
  return token.trim() || null;
}

export async function storeSession(
  redis: RedisClient,
  token: string,
  user: User,
  ttlSec: number
): Promise<void> {
  const record: SessionRecord = {
    userId: user.id,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt,
  };
  const sessionKey = RedisKeys.authSession(token);
  const indexKey = RedisKeys.authUserSessions(user.id);
  await redis
    .multi()
    .set(sessionKey, JSON.stringify(record), "EX", ttlSec)
    .sadd(indexKey, token)
    .expire(indexKey, ttlSec)
    .exec();
}

export async function loadSession(
  redis: RedisClient,
  token: string
): Promise<SessionRecord | null> {
  const raw = await redis.get(RedisKeys.authSession(token));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SessionRecord;
  } catch {
    return null;
  }
}

/** Remaining Redis TTL for a session token; 0 if missing/expired. */
export async function sessionExpiresIn(
  redis: RedisClient,
  token: string
): Promise<number> {
  const ttl = await redis.ttl(RedisKeys.authSession(token));
  return ttl > 0 ? ttl : 0;
}

/** Sliding session expiry while the client remains active. */
export async function touchSession(
  redis: RedisClient,
  token: string,
  ttlSec: number,
  userId?: string
): Promise<void> {
  const multi = redis.multi().expire(RedisKeys.authSession(token), ttlSec);
  if (userId) {
    multi.expire(RedisKeys.authUserSessions(userId), ttlSec);
  }
  await multi.exec();
}

export async function clearSession(
  redis: RedisClient,
  token: string
): Promise<void> {
  const session = await loadSession(redis, token);
  const multi = redis.multi().del(RedisKeys.authSession(token));
  if (session) {
    multi.srem(RedisKeys.authUserSessions(session.userId), token);
  }
  await multi.exec();
}

/** Revoke every indexed session for a user. Returns number of tokens cleared. */
export async function clearAllSessions(
  redis: RedisClient,
  userId: string
): Promise<number> {
  const indexKey = RedisKeys.authUserSessions(userId);
  const tokens = await redis.smembers(indexKey);
  if (tokens.length === 0) {
    await redis.del(indexKey);
    return 0;
  }
  const multi = redis.multi();
  for (const token of tokens) {
    multi.del(RedisKeys.authSession(token));
  }
  multi.del(indexKey);
  await multi.exec();
  return tokens.length;
}

/**
 * Count live sessions for a user, pruning index members whose session keys expired.
 */
export async function countUserSessions(
  redis: RedisClient,
  userId: string
): Promise<number> {
  const indexKey = RedisKeys.authUserSessions(userId);
  const tokens = await redis.smembers(indexKey);
  if (tokens.length === 0) return 0;

  const stale: string[] = [];
  let alive = 0;
  for (const token of tokens) {
    const exists = await redis.exists(RedisKeys.authSession(token));
    if (exists) alive += 1;
    else stale.push(token);
  }
  if (stale.length > 0) {
    const multi = redis.multi();
    for (const token of stale) {
      multi.srem(indexKey, token);
    }
    await multi.exec();
  }
  return alive;
}

/**
 * Prune expired index members, then evict lowest-TTL sessions until
 * `maxSessions` remain. Sliding TTL makes lowest remaining TTL ≈ LRU.
 * Returns the live session count after enforcement.
 */
export async function enforceSessionCap(
  redis: RedisClient,
  userId: string,
  maxSessions: number
): Promise<number> {
  if (maxSessions < 1) {
    throw new Error("maxSessions must be >= 1");
  }
  await countUserSessions(redis, userId);
  const indexKey = RedisKeys.authUserSessions(userId);
  const tokens = await redis.smembers(indexKey);
  if (tokens.length <= maxSessions) return tokens.length;

  const scored: Array<{ token: string; ttl: number }> = [];
  for (const token of tokens) {
    const ttl = await redis.ttl(RedisKeys.authSession(token));
    scored.push({ token, ttl: ttl > 0 ? ttl : 0 });
  }
  scored.sort((a, b) => a.ttl - b.ttl);
  const toEvict = scored.slice(0, scored.length - maxSessions);
  const multi = redis.multi();
  for (const { token } of toEvict) {
    multi.del(RedisKeys.authSession(token));
    multi.srem(indexKey, token);
  }
  await multi.exec();
  return maxSessions;
}

export function sessionToUser(session: SessionRecord): User {
  return {
    id: session.userId,
    email: session.email,
    displayName: session.displayName,
    createdAt: session.createdAt,
  };
}
