export type RateLimiter = {
  allow: (key: string, nowMs?: number) => boolean;
};

/**
 * Fixed-window counter limiter. Allows `limit` requests per `windowMs`.
 * `limit <= 0` disables limiting.
 */
export function createFixedWindowRateLimiter(
  limit: number,
  windowMs: number
): RateLimiter {
  const hits = new Map<string, { windowStart: number; count: number }>();

  return {
    allow(key: string, nowMs = Date.now()): boolean {
      if (limit <= 0) return true;
      const current = hits.get(key);
      if (!current || nowMs - current.windowStart >= windowMs) {
        hits.set(key, { windowStart: nowMs, count: 1 });
        return true;
      }
      if (current.count >= limit) return false;
      current.count += 1;
      return true;
    },
  };
}
