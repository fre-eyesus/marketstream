export function nowIso(): string {
  return new Date().toISOString();
}

/** Stable identity for tick apply / late-merge dedupe under at-least-once redelivery. */
export function tickApplyKey(tick: {
  symbol: string;
  ts: string;
  source: string;
  price: number;
  volume: number;
}): string {
  return `${tick.symbol}|${tick.ts}|${tick.source}|${tick.price}|${tick.volume}`;
}
