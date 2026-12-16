/**
 * Optional ingestion gates: API key + IP allowlist.
 * Empty expected key / empty allowlist disables each gate.
 */

export function parseIpAllowlist(raw: string | undefined | null): Set<string> | null {
  if (!raw || !raw.trim()) return null;
  const entries = raw
    .split(",")
    .map((s) => normalizeIp(s.trim()))
    .filter(Boolean);
  return entries.length > 0 ? new Set(entries) : null;
}

/** Strip IPv6-mapped IPv4 prefix and surrounding brackets. */
export function normalizeIp(ip: string): string {
  let value = ip.trim();
  if (value.startsWith("[") && value.endsWith("]")) {
    value = value.slice(1, -1);
  }
  if (value.startsWith("::ffff:")) {
    value = value.slice("::ffff:".length);
  }
  // Drop ephemeral port if a proxy sent host:port (IPv4 only).
  if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(value)) {
    value = value.replace(/:\d+$/, "");
  }
  return value;
}

export function clientIpFromHeaders(
  forwardedFor: string | undefined,
  remoteAddress: string | undefined
): string {
  const fromXff = forwardedFor?.split(",")[0]?.trim();
  return normalizeIp(fromXff || remoteAddress || "unknown");
}

export function isIpAllowed(
  ip: string,
  allowlist: Set<string> | null
): boolean {
  if (!allowlist) return true;
  return allowlist.has(normalizeIp(ip));
}

/**
 * Read ingest API key from X-API-Key or Authorization: Bearer.
 * Returns null when neither header provides a token.
 */
export function readIngestApiKey(headers: {
  "x-api-key"?: string | string[] | undefined;
  authorization?: string | string[] | undefined;
}): string | null {
  const rawKey = headers["x-api-key"];
  const apiKey = Array.isArray(rawKey) ? rawKey[0] : rawKey;
  if (apiKey && apiKey.trim()) return apiKey.trim();

  const rawAuth = headers.authorization;
  const auth = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  if (!auth) return null;
  const [scheme, token] = auth.split(" ");
  if (!scheme || scheme.toLowerCase() !== "bearer" || !token) return null;
  return token.trim() || null;
}

/** When expected is empty/unset, the gate is off (always valid). */
export function isApiKeyValid(
  provided: string | null,
  expected: string | undefined | null
): boolean {
  if (!expected || !expected.trim()) return true;
  return provided !== null && provided === expected.trim();
}
