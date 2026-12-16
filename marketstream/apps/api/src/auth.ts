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
  await redis.set(
    RedisKeys.authSession(token),
    JSON.stringify(record),
    "EX",
    ttlSec
  );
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

/** Sliding session expiry while the client remains active. */
export async function touchSession(
  redis: RedisClient,
  token: string,
  ttlSec: number
): Promise<void> {
  await redis.expire(RedisKeys.authSession(token), ttlSec);
}

export async function clearSession(
  redis: RedisClient,
  token: string
): Promise<void> {
  await redis.del(RedisKeys.authSession(token));
}

export function sessionToUser(session: SessionRecord): User {
  return {
    id: session.userId,
    email: session.email,
    displayName: session.displayName,
    createdAt: session.createdAt,
  };
}
