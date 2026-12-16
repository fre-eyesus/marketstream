import assert from "node:assert/strict";
import type { Server } from "node:http";
import test from "node:test";
import type { AppConfig } from "@marketstream/config";
import type { DbPool } from "@marketstream/database";
import type { RedisClient } from "@marketstream/redis";
import type { PlatformReadinessReport } from "@marketstream/shared";
import { createApp, type PlatformReadyMetrics } from "./app.js";

function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://unused",
    REDIS_URL: "redis://unused",
    KAFKA_BROKERS: "localhost:19092",
    LOG_LEVEL: "error",
    API_PORT: 0,
    WEBSOCKET_PORT: 3002,
    METRICS_PORT: 9103,
    INGESTION_PORT: 3003,
    BAR_IDLE_FLUSH_MS: 500,
    BAR_IDLE_GRACE_MS: 250,
    AUTH_TOKEN_TTL_SEC: 86400,
    AUTH_MAX_SESSIONS_PER_USER: 8,
    PLATFORM_READY_URLS: "mock=http://127.0.0.1:9/ready",
    PLATFORM_READY_COLD_START_GRACE_SEC: 120,
    INGESTION_RATE_LIMIT_PER_SEC: 200,
    INGESTION_API_KEY: "",
    INGESTION_IP_ALLOWLIST: "",
    OPEN_BAR_TTL_SEC: 86400,
    ALERT_LAST_PRICE_TTL_SEC: 86400,
    LAST_TICK_TTL_SEC: 86400,
    LAST_BAR_TTL_SEC: 86400,
    API_RATE_LIMIT_PER_SEC: 50,
    PROMETHEUS_URL: "",
    kafkaBrokers: ["localhost:19092"],
    dotenvPath: null,
    platformReadyUrls: "mock=http://127.0.0.1:9/ready",
    ...overrides,
  };
}

function stubDb(): DbPool {
  return { end: async () => undefined } as unknown as DbPool;
}

function stubRedis(): RedisClient {
  return { disconnect: () => undefined } as unknown as RedisClient;
}

function failingReport(): PlatformReadinessReport {
  return {
    ok: false,
    service: "platform",
    checkedAt: new Date().toISOString(),
    dependencies: [
      {
        name: "mock",
        url: "http://127.0.0.1:9/ready",
        ok: false,
        latencyMs: 1,
        error: "forced failure",
      },
    ],
  };
}

async function listen(
  server: Server
): Promise<{ base: string; close: () => Promise<void> }> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return {
    base: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      ),
  };
}

test("GET /platform/ready leaves gauges untouched during cold-start grace", async () => {
  let readySets = 0;
  let failureIncs = 0;
  const metrics: PlatformReadyMetrics = {
    ready: {
      set: () => {
        readySets += 1;
      },
    },
    failures: {
      inc: () => {
        failureIncs += 1;
      },
    },
  };

  const started = Date.now();
  const { server } = createApp(testConfig(), {
    platformMetrics: metrics,
    processStartedAtMs: started,
    checkPlatformReadyFn: async () => failingReport(),
    db: stubDb(),
    redis: stubRedis(),
  });
  const { base, close } = await listen(server);
  try {
    const res = await fetch(`${base}/platform/ready`);
    assert.equal(res.status, 503);
    const body = (await res.json()) as {
      ok: boolean;
      coldStartRemainingSec: number;
    };
    assert.equal(body.ok, false);
    assert.ok(body.coldStartRemainingSec > 0);
    assert.equal(readySets, 0, "ready gauge must stay untouched in grace");
    assert.equal(failureIncs, 0, "failure counter must stay untouched in grace");
  } finally {
    await close();
  }
});

test("GET /meta includes Prometheus ingest reject totals when configured", async () => {
  const { server } = createApp(
    testConfig({ PROMETHEUS_URL: "http://prometheus.test" }),
    {
      db: stubDb(),
      redis: stubRedis(),
      fetchIngestRejectsFn: async (url) => {
        assert.equal(url, "http://prometheus.test");
        return {
          byReason: { invalid: 2, rate_limit: 9 },
          source: "prometheus",
          scrapedAt: "2026-05-01T12:00:00.000Z",
        };
      },
    }
  );
  const { base, close } = await listen(server);
  try {
    const res = await fetch(`${base}/meta`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      prometheusUrlConfigured: boolean;
      rejectSpikeSilenceCmd: string;
      ingestRejectsByReason: Record<string, number>;
      ingestRejectsSource: string;
      ingestRejectsScrapedAt: string;
    };
    assert.equal(body.prometheusUrlConfigured, true);
    assert.match(body.rejectSpikeSilenceCmd, /am:silence create/);
    assert.deepEqual(body.ingestRejectsByReason, {
      invalid: 2,
      rate_limit: 9,
    });
    assert.equal(body.ingestRejectsSource, "prometheus");
    assert.equal(body.ingestRejectsScrapedAt, "2026-05-01T12:00:00.000Z");
  } finally {
    await close();
  }
});

test("GET /meta omits ingest rejects when Prometheus scrape fails", async () => {
  const { server } = createApp(testConfig({ PROMETHEUS_URL: "http://down" }), {
    db: stubDb(),
    redis: stubRedis(),
    fetchIngestRejectsFn: async () => null,
  });
  const { base, close } = await listen(server);
  try {
    const res = await fetch(`${base}/meta`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.prometheusUrlConfigured, true);
    assert.equal(body.ingestRejectsByReason, undefined);
    assert.match(String(body.rejectSpikeSilenceCmd ?? ""), /am:silence create/);
  } finally {
    await close();
  }
});

test("GET /platform/ready publishes ready=0 after cold-start grace", async () => {
  let lastReady: number | null = null;
  let failureIncs = 0;
  const metrics: PlatformReadyMetrics = {
    ready: {
      set: (_labels, value) => {
        lastReady = value;
      },
    },
    failures: {
      inc: () => {
        failureIncs += 1;
      },
    },
  };

  const { server } = createApp(
    testConfig({ PLATFORM_READY_COLD_START_GRACE_SEC: 30 }),
    {
      platformMetrics: metrics,
      processStartedAtMs: Date.now() - 60_000,
      checkPlatformReadyFn: async () => failingReport(),
      db: stubDb(),
      redis: stubRedis(),
    }
  );
  const { base, close } = await listen(server);
  try {
    const res = await fetch(`${base}/platform/ready`);
    assert.equal(res.status, 503);
    const body = (await res.json()) as { coldStartRemainingSec: number };
    assert.equal(body.coldStartRemainingSec, 0);
    assert.equal(lastReady, 0);
    assert.equal(failureIncs, 1);
  } finally {
    await close();
  }
});
