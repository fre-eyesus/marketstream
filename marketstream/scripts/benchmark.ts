import { loadConfig } from "@marketstream/config";
import { createLogger } from "@marketstream/logger";
import { TickSchema } from "@marketstream/schemas";

const log = createLogger({ service: "benchmark" });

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
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ready: ${url}`);
}

async function main(): Promise<void> {
  const config = loadConfig();
  const port = config.INGESTION_PORT;
  const count = Number(process.env.BENCH_COUNT ?? 10_000);
  const symbol = process.env.BENCH_SYMBOL ?? "AAPL";
  const concurrency = Math.max(1, Number(process.env.BENCH_CONCURRENCY ?? 8));
  const readyUrl =
    process.env.BENCH_READY_URL ?? `http://localhost:${port}/ready`;

  await waitForReady(readyUrl, Number(process.env.BENCH_READY_TIMEOUT_MS ?? 30_000));
  log.info("Ingestion ready; starting load", { count, concurrency, symbol });

  const started = Date.now();
  let ok = 0;
  let next = 0;

  async function worker(): Promise<void> {
    while (true) {
      const i = next;
      next += 1;
      if (i >= count) return;

      const tick = TickSchema.parse({
        type: "tick",
        symbol,
        price: 100 + Math.random() * 50,
        volume: Math.floor(Math.random() * 1000) + 1,
        ts: new Date(Date.now() + i).toISOString(),
        source: "benchmark",
      });

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      const apiKey = process.env.INGESTION_API_KEY?.trim();
      if (apiKey) headers["X-API-Key"] = apiKey;
      const res = await fetch(`http://localhost:${port}/ticks`, {
        method: "POST",
        headers,
        body: JSON.stringify(tick),
      });
      if (res.ok) ok += 1;
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const elapsedMs = Date.now() - started;
  const rate = (ok / (elapsedMs / 1000)).toFixed(1);
  log.info("Benchmark complete", {
    ok,
    count,
    concurrency,
    elapsedMs,
    ratePerSec: rate,
  });
}

main().catch((error) => {
  log.error("Benchmark failed", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
