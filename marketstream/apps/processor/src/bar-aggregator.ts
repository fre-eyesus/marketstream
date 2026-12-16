import type { Tick } from "@marketstream/schemas";
import { DEFAULT_BAR_INTERVAL } from "@marketstream/shared";

export interface OpenBar {
  symbol: string;
  interval: typeof DEFAULT_BAR_INTERVAL;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  startTs: number;
  endTs: number;
}

export type ApplyTickResult =
  | { kind: "open"; bar: OpenBar; previous?: undefined }
  | { kind: "update"; bar: OpenBar; previous?: undefined }
  | { kind: "roll"; previous: OpenBar; bar: OpenBar }
  | { kind: "late"; bucketStartTs: number; tick: Tick };

export function bucketStartMs(tsMs: number, intervalMs = 1000): number {
  return Math.floor(tsMs / intervalMs) * intervalMs;
}

export function openBarKey(
  symbol: string,
  interval: string = DEFAULT_BAR_INTERVAL
): string {
  return `${symbol}:${interval}`;
}

export function createOpenBar(tick: Tick, startTs: number): OpenBar {
  const tsMs = Date.parse(tick.ts);
  return {
    symbol: tick.symbol,
    interval: DEFAULT_BAR_INTERVAL,
    open: tick.price,
    high: tick.price,
    low: tick.price,
    close: tick.price,
    volume: tick.volume,
    startTs,
    endTs: tsMs,
  };
}

export function applyTickToOpenBar(bar: OpenBar, tick: Tick): OpenBar {
  const tsMs = Date.parse(tick.ts);
  return {
    ...bar,
    high: Math.max(bar.high, tick.price),
    low: Math.min(bar.low, tick.price),
    close: tick.price,
    volume: bar.volume + tick.volume,
    endTs: Math.max(bar.endTs, tsMs),
  };
}

/**
 * Pure bar-bucket decision for a symbol.
 * - same bucket → update
 * - newer bucket → flush previous, open new
 * - older bucket → late tick (caller merges into closed bar)
 */
export function applyTick(
  current: OpenBar | undefined,
  tick: Tick
): ApplyTickResult {
  const tsMs = Date.parse(tick.ts);
  if (Number.isNaN(tsMs)) {
    throw new Error(`Invalid tick timestamp: ${tick.ts}`);
  }
  const start = bucketStartMs(tsMs);

  if (!current) {
    return { kind: "open", bar: createOpenBar(tick, start) };
  }

  if (start < current.startTs) {
    return { kind: "late", bucketStartTs: start, tick };
  }

  if (start > current.startTs) {
    return {
      kind: "roll",
      previous: current,
      bar: createOpenBar(tick, start),
    };
  }

  return { kind: "update", bar: applyTickToOpenBar(current, tick) };
}

/** Open bars whose bucket ended at least `graceMs` ago are idle and should flush. */
export function selectIdleBars(
  openBars: Iterable<OpenBar>,
  nowMs: number,
  intervalMs = 1000,
  graceMs = 250
): OpenBar[] {
  const cutoff = nowMs - graceMs;
  return [...openBars].filter((bar) => bar.startTs + intervalMs <= cutoff);
}
