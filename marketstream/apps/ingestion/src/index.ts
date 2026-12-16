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
import { runReadinessChecks } from "@marketstream/shared";
import { createFixedWindowRateLimiter } from "./rate-limit.js";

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
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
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
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "ingestion" }));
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
      res.end(JSON.stringify(report));
      return;
    }

    if (req.method === "POST" && url.pathname === "/ticks") {
      const clientKey =
        (req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim() ||
        req.socket.remoteAddress ||
        "unknown";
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
    log.info("Ingestion listening", { port: config.INGESTION_PORT });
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
