import http from "node:http";
import { loadConfig } from "@marketstream/config";
import {
  checkKafka,
  createKafkaClient,
  createProducer,
  sendJson,
  TOPICS,
} from "@marketstream/kafka";
import { createLogger } from "@marketstream/logger";
import { MetricsRegistry, startMetricsServer } from "@marketstream/metrics";
import { TickSchema } from "@marketstream/schemas";
import {
  clientIpFromHeaders,
  createFixedWindowRateLimiter,
  isApiKeyValid,
  isIpAllowed,
  parseIpAllowlist,
  readIngestApiKey,
  runReadinessChecks,
} from "@marketstream/shared";

const config = loadConfig();
const log = createLogger({ service: "ingestion", level: config.LOG_LEVEL });
const metrics = new MetricsRegistry();
const ticksReceived = metrics.counter(
  "marketstream_ingestion_ticks_total",
  "Ticks accepted by ingestion"
);
const ticksRejected = metrics.counter(
  "marketstream_ingestion_ticks_rejected_total",
  "Ticks rejected by ingestion"
);
const rateLimiter = createFixedWindowRateLimiter(
  config.INGESTION_RATE_LIMIT_PER_SEC,
  1000
);
const ipAllowlist = parseIpAllowlist(config.INGESTION_IP_ALLOWLIST);
const apiKeyExpected = config.INGESTION_API_KEY;

async function main(): Promise<void> {
  const kafka = createKafkaClient({
    brokers: config.kafkaBrokers,
    clientId: "marketstream-ingestion",
  });
  const producer = await createProducer(kafka);
  startMetricsServer(metrics, 9101, {
    service: "ingestion",
    probes: [
      {
        name: "kafka",
        check: () =>
          checkKafka({
            brokers: config.kafkaBrokers,
            clientId: "marketstream-ingestion-ready",
          }),
      },
    ],
  });

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url ?? "/", "http://localhost");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, X-API-Key, Authorization"
    );
    res.on("finish", () => {
      if (url.pathname === "/health" || url.pathname === "/ready") return;
      log.info("http", {
        method: req.method,
        path: url.pathname,
        status: res.statusCode,
        durationMs: Date.now() - started,
      });
    });

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === "GET" && url.pathname === "/health") {
      const rejectsByReason = ticksRejected.totalsBy("reason");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          service: "ingestion",
          apiKeyGate: Boolean(apiKeyExpected.trim()),
          ipAllowlistSize: ipAllowlist ? ipAllowlist.size : 0,
          rejectsByReason,
        })
      );
      return;
    }

    if (req.method === "GET" && url.pathname === "/ready") {
      const report = await runReadinessChecks("ingestion", [
        {
          name: "kafka",
          check: () =>
            checkKafka({
              brokers: config.kafkaBrokers,
              clientId: "marketstream-ingestion-ready",
            }),
        },
      ]);
      res.writeHead(report.ok ? 200 : 503, {
        "Content-Type": "application/json",
      });
      res.end(
        JSON.stringify({
          ...report,
          apiKeyGate: Boolean(apiKeyExpected.trim()),
          ipAllowlistSize: ipAllowlist ? ipAllowlist.size : 0,
        })
      );
      return;
    }

    if (req.method === "POST" && url.pathname === "/ticks") {
      const clientKey = clientIpFromHeaders(
        req.headers["x-forwarded-for"] as string | undefined,
        req.socket.remoteAddress
      );
      if (!isIpAllowed(clientKey, ipAllowlist)) {
        ticksRejected.inc({ reason: "ip_deny" });
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accepted: false,
            error: "Client IP not allowlisted",
          })
        );
        return;
      }
      const providedKey = readIngestApiKey(req.headers);
      if (!isApiKeyValid(providedKey, apiKeyExpected)) {
        ticksRejected.inc({ reason: "unauthorized" });
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accepted: false,
            error: "Invalid or missing API key",
          })
        );
        return;
      }
      if (!rateLimiter.allow(clientKey)) {
        ticksRejected.inc({ reason: "rate_limit" });
        res.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": "1",
        });
        res.end(
          JSON.stringify({
            accepted: false,
            error: "Rate limit exceeded",
          })
        );
        return;
      }

      const maxBytes = Number(process.env.INGESTION_MAX_BODY_BYTES ?? 64_000);
      const contentType = req.headers["content-type"] ?? "";
      if (!contentType.toLowerCase().includes("application/json")) {
        ticksRejected.inc({ reason: "content_type" });
        res.writeHead(415, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accepted: false,
            error: "Content-Type must be application/json",
          })
        );
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      let tooLarge = false;
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxBytes) {
          tooLarge = true;
          break;
        }
        chunks.push(buf);
      }
      if (tooLarge) {
        ticksRejected.inc({ reason: "too_large" });
        res.writeHead(413, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accepted: false,
            error: `Payload exceeds ${maxBytes} bytes`,
          })
        );
        return;
      }

      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const tick = TickSchema.parse(body);
        await sendJson(producer, TOPICS.MARKET_TICKS, {
          key: tick.symbol,
          value: tick,
        });
        ticksReceived.inc({ symbol: tick.symbol });
        res.writeHead(202, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ accepted: true }));
      } catch (error) {
        ticksRejected.inc({ reason: "invalid" });
        log.warn("Rejected tick", {
          error: error instanceof Error ? error.message : String(error),
        });
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accepted: false,
            error: error instanceof Error ? error.message : String(error),
          })
        );
      }
      return;
    }

    res.writeHead(404);
    res.end();
  });

  server.listen(config.INGESTION_PORT, () => {
    log.info("Ingestion listening", {
      port: config.INGESTION_PORT,
      apiKeyGate: Boolean(apiKeyExpected.trim()),
      ipAllowlist: ipAllowlist ? ipAllowlist.size : 0,
    });
  });

  const shutdown = async () => {
    log.info("Shutting down ingestion");
    server.close();
    await producer.disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  log.error("Ingestion failed to start", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
