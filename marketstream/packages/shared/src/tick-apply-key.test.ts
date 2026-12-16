import assert from "node:assert/strict";
import test from "node:test";
import { tickApplyKey } from "./index.js";

test("tickApplyKey is stable for identical ticks", () => {
  const tick = {
    symbol: "AAPL",
    ts: "2026-12-16T10:00:00.500Z",
    source: "integration",
    price: 99.5,
    volume: 3,
  };
  assert.equal(tickApplyKey(tick), tickApplyKey({ ...tick }));
  assert.equal(
    tickApplyKey(tick),
    "AAPL|2026-12-16T10:00:00.500Z|integration|99.5|3"
  );
});

test("tickApplyKey changes when volume differs", () => {
  const base = {
    symbol: "AAPL",
    ts: "2026-12-16T10:00:00.500Z",
    source: "integration",
    price: 99.5,
    volume: 3,
  };
  assert.notEqual(tickApplyKey(base), tickApplyKey({ ...base, volume: 4 }));
});
