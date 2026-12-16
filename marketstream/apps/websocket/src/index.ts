import { createServer } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { loadConfig } from "@marketstream/config";
import { createLogger } from "@marketstream/logger";
import { MetricsRegistry, startMetricsServer } from "@marketstream/metrics";
import {
  checkRedis,
  createRedisClient,
  RedisChannels,
  subscribeJson,
} from "@marketstream/redis";
import { runReadinessChecks } from "@marketstream/shared";

const config = loadConfig();
const log = createLogger({ service: "websocket", level: config.LOG_LEVEL });
const metrics = new MetricsRegistry();
const connections = metrics.gauge(
  "marketstream_websocket_connections",
  "Active websocket connections"
);
const messagesSent = metrics.counter(
  "marketstream_websocket_messages_total",
  "Messages pushed to clients"
);
const disconnects = metrics.counter(
  "marketstream_websocket_disconnects_total",
  "Websocket client disconnects by reason"
);

type ClientState = {
  socket: WebSocket;
  symbols: Set<string> | null;
  alive: boolean;
  closeReason: "close" | "error" | "timeout";
  pingTimer?: ReturnType<typeof setInterval>;
};

const pingIntervalMs = Math.max(
  0,
  Number(process.env.WEBSOCKET_PING_INTERVAL_MS ?? 30_000)
);

async function main(): Promise<void> {
  const clients = new Set<ClientState>();
  // Dedicated command client for readiness — subscriber-mode PING is not "PONG".
  const redis = createRedisClient(config.REDIS_URL);
  const subscriber = createRedisClient(config.REDIS_URL);

  await subscribeJson(
    subscriber,
    [RedisChannels.ticks, RedisChannels.bars, RedisChannels.alerts],
    (channel, payload) => {
      const symbol =
        payload &&
        typeof payload === "object" &&
        "symbol" in payload &&
        typeof (payload as { symbol: unknown }).symbol === "string"
          ? (payload as { symbol: string }).symbol
          : null;

      const envelope = JSON.stringify({ channel, data: payload });
      for (const client of clients) {
        if (client.socket.readyState !== client.socket.OPEN) continue;
        if (
          client.symbols &&
          symbol &&
          !client.symbols.has(symbol)
        ) {
          continue;
        }
        client.socket.send(envelope);
        messagesSent.inc({ channel });
      }
    }
  );

  const server = createServer(async (req, res) => {
    const started = Date.now();
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    res.on("finish", () => {
      if (pathname === "/health" || pathname === "/ready") return;
      log.info("http", {
        method: req.method,
        path: pathname,
        status: res.statusCode,
        durationMs: Date.now() - started,
      });
    });
    if (pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ ok: true, service: "websocket", clients: clients.size })
      );
      return;
    }
    if (pathname === "/ready") {
      const report = await runReadinessChecks("websocket", [
        { name: "redis", check: () => checkRedis(redis) },
      ]);
      res.writeHead(report.ok ? 200 : 503, {
        "Content-Type": "application/json",
      });
      res.end(JSON.stringify({ ...report, clients: clients.size }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const wss = new WebSocketServer({ server });
  wss.on("connection", (socket) => {
    const state: ClientState = {
      socket,
      symbols: null,
      alive: true,
      closeReason: "close",
    };
    clients.add(state);
    connections.set({}, clients.size);
    log.info("Client connected", { clients: clients.size });

    socket.send(
      JSON.stringify({
        channel: "system",
        data: {
          message: "subscribed",
          channels: [
            RedisChannels.ticks,
            RedisChannels.bars,
            RedisChannels.alerts,
          ],
          pingIntervalMs: pingIntervalMs > 0 ? pingIntervalMs : null,
        },
      })
    );

    if (pingIntervalMs > 0) {
      state.pingTimer = setInterval(() => {
        if (socket.readyState !== socket.OPEN) return;
        if (!state.alive) {
          log.info("Terminating unresponsive websocket client");
          state.closeReason = "timeout";
          socket.terminate();
          return;
        }
        state.alive = false;
        socket.ping();
      }, pingIntervalMs);
    }

    socket.on("pong", () => {
      state.alive = true;
    });

    socket.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as {
          action?: string;
          symbols?: string[];
        };
        if (msg.action === "ping") {
          state.alive = true;
          socket.send(
            JSON.stringify({
              channel: "system",
              data: { message: "pong", ts: new Date().toISOString() },
            })
          );
          return;
        }
        if (msg.action === "subscribe" && Array.isArray(msg.symbols)) {
          state.symbols = new Set(msg.symbols);
          socket.send(
            JSON.stringify({
              channel: "system",
              data: { message: "filter.updated", symbols: [...state.symbols] },
            })
          );
        }
        if (msg.action === "subscribe_all") {
          state.symbols = null;
        }
      } catch {
        // ignore malformed client messages
      }
    });

    let cleaned = false;
    const cleanup = (reason: ClientState["closeReason"]) => {
      if (cleaned) return;
      cleaned = true;
      if (state.pingTimer) clearInterval(state.pingTimer);
      clients.delete(state);
      connections.set({}, clients.size);
      disconnects.inc({ reason: reason === "close" ? state.closeReason : reason });
    };
    socket.on("close", () => cleanup("close"));
    socket.on("error", () => cleanup("error"));
  });

  const metricsPort = Number(process.env.WEBSOCKET_METRICS_PORT ?? 9104);
  startMetricsServer(metrics, metricsPort, {
    service: "websocket",
    probes: [{ name: "redis", check: () => checkRedis(redis) }],
    healthExtras: () => ({ clients: clients.size }),
  });
  server.listen(config.WEBSOCKET_PORT, () => {
    log.info("WebSocket listening", { port: config.WEBSOCKET_PORT });
  });

  const shutdown = () => {
    log.info("Shutting down websocket");
    for (const client of clients) client.socket.close();
    wss.close();
    server.close();
    redis.disconnect();
    subscriber.disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  log.error("WebSocket failed to start", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
