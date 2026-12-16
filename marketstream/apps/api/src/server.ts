import { loadConfig } from "@marketstream/config";
import { checkPostgres } from "@marketstream/database";
import { checkKafka } from "@marketstream/kafka";
import { MetricsRegistry, startMetricsServer } from "@marketstream/metrics";
import { checkRedis } from "@marketstream/redis";
import { createApp } from "./app.js";

const config = loadConfig();
const metrics = new MetricsRegistry();
metrics.gauge("marketstream_api_up", "API process up").set({}, 1);
const platformReady = metrics.gauge(
  "marketstream_platform_ready",
  "1 when last /platform/ready check succeeded"
);
const platformReadyFailures = metrics.counter(
  "marketstream_platform_ready_failures_total",
  "Count of /platform/ready checks that failed"
);
const { server, db, redis, log } = createApp(config, {
  platformMetrics: {
    ready: platformReady,
    failures: platformReadyFailures,
  },
});
startMetricsServer(metrics, 9103, {
  service: "api",
  probes: [
    { name: "postgres", check: () => checkPostgres(db) },
    { name: "redis", check: () => checkRedis(redis) },
    {
      name: "kafka",
      check: () =>
        checkKafka({
          brokers: config.kafkaBrokers,
          clientId: "marketstream-api-ready",
        }),
    },
  ],
});

server.listen(config.API_PORT, () => {
  log.info("API listening", { port: config.API_PORT });
});

const shutdown = async () => {
  log.info("Shutting down API");
  server.close();
  await db.end();
  redis.disconnect();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
