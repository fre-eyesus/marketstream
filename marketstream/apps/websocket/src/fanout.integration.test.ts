import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { loadConfig } from "@marketstream/config";
import {
  createRedisClient,
  publishJson,
  RedisChannels,
} from "@marketstream/redis";
import type { Tick } from "@marketstream/schemas";
import WebSocket from "ws";

const runLive = process.env.RUN_INTEGRATION === "1";
const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../.."
);

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | undefined | null | false>,
  timeoutMs = 20_000
): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await fn();
    if (value) return value as T;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function stopService(child: ChildProcess | undefined): void {
  if (!child?.pid) return;
  child.kill("SIGTERM");
  setTimeout(() => {
    if (!child.killed) child.kill("SIGKILL");
  }, 2000).unref();
}

test(
  "integration: websocket fans out redis ticks to subscribed clients",
  { skip: !runLive },
  async () => {
    const config = loadConfig();
    const port = 13_002;
    const metricsPort = 19_104;
    const symbol = `WS${randomUUID().slice(0, 8).toUpperCase()}`;
    const redis = createRedisClient(config.REDIS_URL);
    let child: ChildProcess | undefined;
    let socket: WebSocket | undefined;

    try {
      child = spawn("pnpm", ["--filter", "@marketstream/websocket", "start"], {
        cwd: rootDir,
        env: {
          ...process.env,
          WEBSOCKET_PORT: String(port),
          WEBSOCKET_METRICS_PORT: String(metricsPort),
          MARKETSTREAM_SKIP_DOTENV: "1",
          REDIS_URL: config.REDIS_URL,
          LOG_LEVEL: "error",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });

      await waitFor("websocket health", async () => {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/health`);
          if (!res.ok) return false;
          const body = (await res.json()) as { ok?: boolean };
          return body.ok === true;
        } catch {
          return false;
        }
      });

      const messages: Array<{ channel: string; data: Tick }> = [];
      socket = await new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`);
        const timer = setTimeout(
          () => reject(new Error("websocket connect timeout")),
          10_000
        );
        ws.on("open", () => {
          clearTimeout(timer);
          resolve(ws);
        });
        ws.on("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });

      socket.on("message", (raw) => {
        try {
          const parsed = JSON.parse(String(raw)) as {
            channel: string;
            data: Tick;
          };
          messages.push(parsed);
        } catch {
          // ignore
        }
      });

      await waitFor("system subscribed", async () =>
        messages.find((m) => m.channel === "system")
      );

      socket.send(JSON.stringify({ action: "subscribe", symbols: [symbol] }));

      await waitFor("filter updated", async () =>
        messages.find(
          (m) =>
            m.channel === "system" &&
            (m.data as unknown as { message?: string }).message ===
              "filter.updated"
        )
      );

      const tick: Tick = {
        type: "tick",
        symbol,
        price: 123.45,
        volume: 9,
        ts: new Date().toISOString(),
        source: "ws-integration",
      };
      await publishJson(redis, RedisChannels.ticks, tick);

      const received = await waitFor("tick fan-out", async () =>
        messages.find(
          (m) =>
            m.channel === RedisChannels.ticks &&
            m.data?.symbol === symbol &&
            m.data?.price === 123.45
        )
      );
      assert.equal(received.data.volume, 9);
    } finally {
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.close();
      }
      stopService(child);
      redis.disconnect();
    }
  }
);
