import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AppConfig } from "@marketstream/config";
import {
  createPool,
  deactivateAlertRule,
  getAlertRuleById,
  getRecentBars,
  getRecentTicks,
  getUserByEmail,
  insertAlertRule,
  listAlertRules,
  listAlertTriggers,
  listInstruments,
  listUsers,
  type DbPool,
} from "@marketstream/database";
import { createLogger, type Logger } from "@marketstream/logger";
import {
  createRedisClient,
  RedisKeys,
  type RedisClient,
} from "@marketstream/redis";
import {
  CreateAlertInputSchema,
  LoginInputSchema,
  type AlertRule,
  type User,
} from "@marketstream/schemas";
import {
  createFixedWindowRateLimiter,
  REJECT_SPIKE_SILENCE_CMD,
  type PlatformReadinessReport,
} from "@marketstream/shared";
import {
  clearAllSessions,
  clearSession,
  countUserSessions,
  createToken,
  enforceSessionCap,
  loadSession,
  readBearerToken,
  sessionExpiresIn,
  sessionToUser,
  storeSession,
  touchSession,
} from "./auth.js";
import {
  checkApiReady,
  checkPlatformGatewayReady,
} from "./ready.js";
import {
  attachRequestIdToErrorBody,
  coldStartGraceRemainingSec,
  isWithinColdStartGrace,
  platformReadyMetricUpdate,
} from "./request-helpers.js";
import { fetchIngestRejectsFromPrometheus } from "./prometheus-rejects.js";

const ALLOWED_BAR_INTERVALS = new Set(["1s", "1m", "5m", "1h"]);

function readUrl(req: IncomingMessage): URL {
  return new URL(req.url ?? "/", "http://localhost");
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Payload exceeds ${maxBytes} bytes`);
    this.name = "PayloadTooLargeError";
  }
}

async function readJson(
  req: IncomingMessage,
  maxBytes = Number(process.env.API_MAX_BODY_BYTES ?? 64_000)
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const OPENAPI_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../docs/openapi.yaml"
);

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): void {
  const rid = res.getHeader("X-Request-Id");
  const payload = attachRequestIdToErrorBody(
    status,
    body,
    typeof rid === "string" ? rid : undefined
  );
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-Request-Id",
    "Access-Control-Expose-Headers": "X-Request-Id",
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

async function refreshAlertCache(
  db: DbPool,
  redis: RedisClient
): Promise<AlertRule[]> {
  const rules = await listAlertRules(db, { activeOnly: true });
  await redis.set(RedisKeys.alertRules(), JSON.stringify(rules));
  return rules;
}

async function requireUser(
  req: IncomingMessage,
  res: ServerResponse,
  redis: RedisClient,
  ttlSec: number
): Promise<User | null> {
  const token = readBearerToken(req);
  if (!token) {
    sendJson(res, 401, { error: "Missing bearer token" });
    return null;
  }
  const session = await loadSession(redis, token);
  if (!session) {
    sendJson(res, 401, { error: "Invalid or expired session" });
    return null;
  }
  await touchSession(redis, token, ttlSec, session.userId);
  return sessionToUser(session);
}

export type PlatformReadyMetrics = {
  /** 1 when last /platform/ready check succeeded, else 0. */
  ready: { set: (labels: Record<string, string>, value: number) => void };
  failures: { inc: (labels?: Record<string, string>, by?: number) => void };
};

export type CreateAppOptions = {
  platformMetrics?: PlatformReadyMetrics;
  /** Override process start time (ms since epoch) for cold-start grace tests. */
  processStartedAtMs?: number;
  /** Inject platform-ready checker (defaults to HTTP gateway aggregation). */
  checkPlatformReadyFn?: (
    platformReadyUrls: string
  ) => Promise<PlatformReadinessReport>;
  /** Inject Prometheus ingest-reject scrape (defaults to live fetch). */
  fetchIngestRejectsFn?: typeof fetchIngestRejectsFromPrometheus;
  db?: DbPool;
  redis?: RedisClient;
};

export function createApp(
  config: AppConfig,
  options: CreateAppOptions = {}
): {
  server: Server;
  db: DbPool;
  redis: RedisClient;
  log: Logger;
} {
  const log = createLogger({ service: "api", level: config.LOG_LEVEL });
  const db = options.db ?? createPool(config.DATABASE_URL);
  const redis = options.redis ?? createRedisClient(config.REDIS_URL);
  const platformMetrics = options.platformMetrics;
  const checkPlatform =
    options.checkPlatformReadyFn ?? checkPlatformGatewayReady;
  const fetchIngestRejects =
    options.fetchIngestRejectsFn ?? fetchIngestRejectsFromPrometheus;
  const tokenTtl = config.AUTH_TOKEN_TTL_SEC;
  const maxSessionsPerUser = config.AUTH_MAX_SESSIONS_PER_USER;
  const coldStartGraceMs =
    config.PLATFORM_READY_COLD_START_GRACE_SEC * 1000;
  const processStartedAt = options.processStartedAtMs ?? Date.now();
  const rateLimiter = createFixedWindowRateLimiter(
    config.API_RATE_LIMIT_PER_SEC,
    1000
  );

  const server = createServer(async (req, res) => {
    const started = Date.now();
    const requestId =
      (typeof req.headers["x-request-id"] === "string" &&
        req.headers["x-request-id"]) ||
      randomUUID();
    res.setHeader("X-Request-Id", requestId);
    res.on("finish", () => {
      const pathOnly = (req.url ?? "/").split("?")[0] ?? "/";
      if (pathOnly === "/health" || pathOnly === "/ready") return;
      log.info("http", {
        requestId,
        method: req.method,
        path: req.url,
        status: res.statusCode,
        durationMs: Date.now() - started,
      });
    });

    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }

    const url = readUrl(req);

    try {
      const mutating =
        req.method === "POST" ||
        req.method === "PUT" ||
        req.method === "PATCH" ||
        req.method === "DELETE";
      if (mutating) {
        const clientKey =
          (req.headers["x-forwarded-for"] as string | undefined)
            ?.split(",")[0]
            ?.trim() ||
          req.socket.remoteAddress ||
          "unknown";
        if (!rateLimiter.allow(clientKey)) {
          sendJson(res, 429, { error: "Rate limit exceeded", requestId });
          return;
        }
      }
      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "api" });
        return;
      }

      if (req.method === "GET" && url.pathname === "/meta") {
        const coldStartRemainingSec = coldStartGraceRemainingSec(
          processStartedAt,
          coldStartGraceMs
        );
        const ingestRejects = await fetchIngestRejects(config.PROMETHEUS_URL);
        sendJson(res, 200, {
          name: "marketstream",
          service: "api",
          version: "0.1.0",
          auth: "lite-email",
          authTokenTtlSec: tokenTtl,
          authMaxSessionsPerUser: maxSessionsPerUser,
          platformReadyColdStartGraceSec:
            config.PLATFORM_READY_COLD_START_GRACE_SEC,
          platformReadyColdStartRemainingSec: coldStartRemainingSec,
          prometheusUrlConfigured: Boolean(config.PROMETHEUS_URL.trim()),
          rejectSpikeSilenceCmd: REJECT_SPIKE_SILENCE_CMD,
          ...(ingestRejects
            ? {
                ingestRejectsByReason: ingestRejects.byReason,
                ingestRejectsSource: ingestRejects.source,
                ingestRejectsScrapedAt: ingestRejects.scrapedAt,
              }
            : {}),
          cors: {
            allowOrigin: "*",
            allowHeaders: [
              "Content-Type",
              "Authorization",
              "X-Request-Id",
            ],
            exposeHeaders: ["X-Request-Id"],
          },
          endpoints: {
            ready: "/ready",
            platformReady: "/platform/ready",
            openapi: "/openapi.yaml",
            docs: "docs/api.md",
          },
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/openapi.yaml") {
        try {
          const yaml = await readFile(OPENAPI_PATH, "utf8");
          res.writeHead(200, {
            "Content-Type": "application/yaml; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "X-Request-Id",
            "Cache-Control": "public, max-age=60",
          });
          res.end(yaml);
        } catch {
          sendJson(res, 404, { error: "OpenAPI stub not found", requestId });
        }
        return;
      }

      if (req.method === "GET" && url.pathname === "/platform/ready") {
        const report = await checkPlatform(config.platformReadyUrls);
        const coldStartRemainingSec = coldStartGraceRemainingSec(
          processStartedAt,
          coldStartGraceMs
        );
        if (platformMetrics) {
          const inColdStart = isWithinColdStartGrace(
            processStartedAt,
            coldStartGraceMs
          );
          const update = platformReadyMetricUpdate(report.ok, inColdStart);
          if (update.ready !== null) {
            platformMetrics.ready.set({}, update.ready);
          }
          if (update.incFailure) {
            platformMetrics.failures.inc({});
          }
        }
        sendJson(res, report.ok ? 200 : 503, {
          ...report,
          coldStartRemainingSec,
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/ready") {
        const report = await checkApiReady({
          db,
          redis,
          kafkaBrokers: config.kafkaBrokers,
        });
        sendJson(res, report.ok ? 200 : 503, report);
        return;
      }

      if (req.method === "POST" && url.pathname === "/auth/login") {
        const body = await readJson(req);
        const parsed = LoginInputSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, {
            error: "Invalid login payload",
            details: parsed.error.issues,
          });
          return;
        }
        const user = await getUserByEmail(db, parsed.data.email);
        if (!user) {
          sendJson(res, 401, { error: "Unknown email" });
          return;
        }
        const token = createToken();
        await storeSession(redis, token, user, tokenTtl);
        const activeSessions = await enforceSessionCap(
          redis,
          user.id,
          maxSessionsPerUser
        );
        sendJson(res, 200, {
          token,
          expiresIn: tokenTtl,
          activeSessions,
          user,
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/auth/me") {
        const token = readBearerToken(req);
        const user = await requireUser(req, res, redis, tokenTtl);
        if (!user || !token) return;
        // touchSession already refreshed TTL; report remaining seconds.
        const expiresIn = await sessionExpiresIn(redis, token);
        const activeSessions = await countUserSessions(redis, user.id);
        sendJson(res, 200, {
          user,
          expiresIn: expiresIn > 0 ? expiresIn : tokenTtl,
          activeSessions,
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/auth/logout") {
        const token = readBearerToken(req);
        if (token) await clearSession(redis, token);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && url.pathname === "/auth/logout-all") {
        const user = await requireUser(req, res, redis, tokenTtl);
        if (!user) return;
        const revoked = await clearAllSessions(redis, user.id);
        sendJson(res, 200, { ok: true, revoked });
        return;
      }

      if (req.method === "POST" && url.pathname === "/instruments/refresh") {
        const instruments = await listInstruments(db);
        const ttlSec = Number(process.env.INSTRUMENTS_CACHE_TTL_SEC ?? 300);
        if (ttlSec > 0) {
          await redis.set(
            RedisKeys.instruments(),
            JSON.stringify(instruments),
            "EX",
            ttlSec
          );
        } else {
          await redis.set(RedisKeys.instruments(), JSON.stringify(instruments));
        }
        sendJson(res, 200, { ok: true, count: instruments.length, instruments });
        return;
      }

      if (req.method === "GET" && url.pathname === "/instruments") {
        const forceRefresh = url.searchParams.get("refresh") === "1";
        if (!forceRefresh) {
          const cached = await redis.get(RedisKeys.instruments());
          if (cached) {
            sendJson(res, 200, JSON.parse(cached), {
              "Cache-Control": "public, max-age=30",
            });
            return;
          }
        }
        const instruments = await listInstruments(db);
        const ttlSec = Number(process.env.INSTRUMENTS_CACHE_TTL_SEC ?? 300);
        if (ttlSec > 0) {
          await redis.set(
            RedisKeys.instruments(),
            JSON.stringify(instruments),
            "EX",
            ttlSec
          );
        } else {
          await redis.set(RedisKeys.instruments(), JSON.stringify(instruments));
        }
        sendJson(res, 200, instruments, {
          "Cache-Control": "public, max-age=30",
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/users") {
        sendJson(res, 200, await listUsers(db));
        return;
      }

      if (req.method === "GET" && url.pathname === "/alerts") {
        const user = await requireUser(req, res, redis, tokenTtl);
        if (!user) return;
        const includeInactive = url.searchParams.get("all") === "1";
        sendJson(
          res,
          200,
          await listAlertRules(db, {
            activeOnly: !includeInactive,
            userId: user.id,
          })
        );
        return;
      }

      if (req.method === "GET" && url.pathname === "/alerts/triggers") {
        const user = await requireUser(req, res, redis, tokenTtl);
        if (!user) return;
        const symbol = url.searchParams.get("symbol") ?? undefined;
        const limitRaw = Number(url.searchParams.get("limit") ?? 50);
        if (!Number.isFinite(limitRaw)) {
          sendJson(res, 400, { error: "limit must be a number" });
          return;
        }
        sendJson(
          res,
          200,
          await listAlertTriggers(db, {
            userId: user.id,
            ...(symbol ? { symbol } : {}),
            limit: limitRaw,
          })
        );
        return;
      }

      if (req.method === "POST" && url.pathname === "/alerts") {
        const user = await requireUser(req, res, redis, tokenTtl);
        if (!user) return;
        const body = await readJson(req);
        const parsed = CreateAlertInputSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, {
            error: "Invalid alert payload",
            details: parsed.error.issues,
          });
          return;
        }

        const instruments = await listInstruments(db);
        if (!instruments.some((item) => item.symbol === parsed.data.symbol)) {
          sendJson(res, 400, { error: `Unknown symbol ${parsed.data.symbol}` });
          return;
        }

        const rule: AlertRule = {
          id: randomUUID(),
          userId: user.id,
          symbol: parsed.data.symbol,
          condition: parsed.data.condition,
          threshold: parsed.data.threshold,
          active: true,
          createdAt: new Date().toISOString(),
        };

        await insertAlertRule(db, rule);
        await refreshAlertCache(db, redis);
        sendJson(res, 201, rule);
        return;
      }

      if (
        (req.method === "GET" || req.method === "DELETE") &&
        url.pathname.startsWith("/alerts/") &&
        !url.pathname.startsWith("/alerts/triggers")
      ) {
        const user = await requireUser(req, res, redis, tokenTtl);
        if (!user) return;
        const alertId = decodeURIComponent(url.pathname.slice("/alerts/".length));
        if (!alertId || alertId.includes("/")) {
          sendJson(res, 400, { error: "Invalid alert id" });
          return;
        }

        if (req.method === "GET") {
          const rule = await getAlertRuleById(db, alertId);
          if (!rule || rule.userId !== user.id) {
            sendJson(res, 404, { error: "Alert not found" });
            return;
          }
          sendJson(res, 200, rule);
          return;
        }

        const updated = await deactivateAlertRule(db, alertId, user.id);
        if (!updated) {
          sendJson(res, 404, { error: "Alert not found" });
          return;
        }
        await refreshAlertCache(db, redis);
        sendJson(res, 200, updated);
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/bars/")) {
        const symbol = decodeURIComponent(url.pathname.slice("/bars/".length));
        if (!symbol) {
          sendJson(res, 400, { error: "symbol required" });
          return;
        }
        const interval = url.searchParams.get("interval") ?? "1s";
        if (!ALLOWED_BAR_INTERVALS.has(interval)) {
          sendJson(res, 400, {
            error: `interval must be one of ${[...ALLOWED_BAR_INTERVALS].join(", ")}`,
          });
          return;
        }
        const limitRaw = Number(url.searchParams.get("limit") ?? 100);
        if (!Number.isFinite(limitRaw) || limitRaw < 1) {
          sendJson(res, 400, { error: "limit must be a positive number" });
          return;
        }
        const bars = await getRecentBars(db, symbol, interval, limitRaw);
        sendJson(res, 200, bars, { "Cache-Control": "public, max-age=1" });
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/ticks/last/")) {
        const symbol = decodeURIComponent(
          url.pathname.slice("/ticks/last/".length)
        );
        const raw = await redis.get(RedisKeys.lastTick(symbol));
        if (!raw) {
          sendJson(res, 404, { error: "No tick for symbol" });
          return;
        }
        sendJson(res, 200, JSON.parse(raw), {
          "Cache-Control": "no-store",
        });
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/ticks/")) {
        const symbol = decodeURIComponent(url.pathname.slice("/ticks/".length));
        if (!symbol || symbol.includes("/")) {
          sendJson(res, 400, { error: "symbol required" });
          return;
        }
        const limitRaw = Number(url.searchParams.get("limit") ?? 50);
        if (!Number.isFinite(limitRaw) || limitRaw < 1) {
          sendJson(res, 400, { error: "limit must be a positive number" });
          return;
        }
        const ticks = await getRecentTicks(db, symbol, limitRaw);
        sendJson(res, 200, ticks, { "Cache-Control": "public, max-age=1" });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: error.message, requestId });
        return;
      }
      log.error("API request failed", {
        requestId,
        path: url.pathname,
        error: error instanceof Error ? error.message : String(error),
      });
      sendJson(res, 500, { error: "Internal server error", requestId });
    }
  });

  return { server, db, redis, log };
}
