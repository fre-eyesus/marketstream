import { loadConfig } from "@marketstream/config";
import { createLogger } from "@marketstream/logger";
import { DEFAULT_SYMBOLS } from "@marketstream/shared";
import { TickSchema } from "@marketstream/schemas";

const config = loadConfig();
const log = createLogger({ service: "simulator", level: config.LOG_LEVEL });

const symbols = (
  process.env.SIM_SYMBOLS?.split(",").map((s) => s.trim()).filter(Boolean) ??
  [...DEFAULT_SYMBOLS]
);

const prices = new Map<string, number>(
  symbols.map((symbol) => [symbol, 100 + Math.random() * 100])
);

const intervalMs = Number(process.env.SIM_INTERVAL_MS ?? 250);
const maxRetries = Math.max(0, Number(process.env.SIM_MAX_RETRIES ?? 3));
const readyTimeoutMs = Math.max(
  1_000,
  Number(process.env.SIM_READY_TIMEOUT_MS ?? 60_000)
);
const ingestionUrl =
  process.env.INGESTION_URL ?? `http://localhost:${config.INGESTION_PORT}/ticks`;
const readyUrl =
  process.env.SIM_READY_URL ??
  ingestionUrl.replace(/\/ticks\/?$/, "/ready");

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForReady(url: string, timeoutMs: number): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { ok?: boolean };
        if (body.ok !== false) return;
      }
    } catch {
      // retry until timeout
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ingestion ready: ${url}`);
}

function ingestHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const apiKey = process.env.INGESTION_API_KEY?.trim();
  if (apiKey) headers["X-API-Key"] = apiKey;
  return headers;
}

async function postTick(body: string): Promise<Response> {
  let attempt = 0;
  while (true) {
    const res = await fetch(ingestionUrl, {
      method: "POST",
      headers: ingestHeaders(),
      body,
    });
    if (res.ok || (res.status < 500 && res.status !== 429) || attempt >= maxRetries) {
      return res;
    }
    attempt += 1;
    const retryAfter = Number(res.headers.get("retry-after") ?? 0);
    const backoffMs = Math.max(retryAfter * 1000, 50 * 2 ** (attempt - 1));
    await sleep(backoffMs);
  }
}

async function sendTick(symbol: string): Promise<void> {
  const prev = prices.get(symbol) ?? 100;
  const drift = (Math.random() - 0.5) * 0.8;
  const next = Math.max(1, Number((prev + drift).toFixed(2)));
  prices.set(symbol, next);

  const tick = TickSchema.parse({
    type: "tick",
    symbol,
    price: next,
    volume: Math.floor(Math.random() * 500) + 1,
    ts: new Date().toISOString(),
    source: "simulator",
  });

  const res = await postTick(JSON.stringify(tick));
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`ingestion rejected tick: ${res.status} ${text}`);
  }
}

async function main(): Promise<void> {
  log.info("Simulator waiting for ingestion", {
    readyUrl,
    readyTimeoutMs,
    ingestionUrl,
  });
  await waitForReady(readyUrl, readyTimeoutMs);
  log.info("Simulator started", {
    symbols,
    intervalMs,
    maxRetries,
    ingestionUrl,
  });

  const timer = setInterval(() => {
    void (async () => {
      for (const symbol of symbols) {
        try {
          await sendTick(symbol);
        } catch (error) {
          log.warn("Failed to send tick", {
            symbol,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    })();
  }, intervalMs);

  const shutdown = () => {
    clearInterval(timer);
    log.info("Simulator stopped");
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  log.error("Simulator failed", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
