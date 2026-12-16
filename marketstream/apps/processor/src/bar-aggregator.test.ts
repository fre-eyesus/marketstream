import assert from "node:assert/strict";
import test from "node:test";
import {
  applyTick,
  bucketStartMs,
  createOpenBar,
  selectIdleBars,
} from "./bar-aggregator.js";

const base = {
  type: "tick" as const,
  symbol: "AAPL",
  volume: 10,
  source: "test",
};

test("opens a bar for the first tick", () => {
  const tick = {
    ...base,
    price: 100,
    ts: "2026-11-11T10:00:00.400Z",
  };
  const result = applyTick(undefined, tick);
  assert.equal(result.kind, "open");
  if (result.kind !== "open") return;
  assert.equal(result.bar.startTs, Date.parse("2026-11-11T10:00:00.000Z"));
  assert.equal(result.bar.open, 100);
  assert.equal(result.bar.volume, 10);
});

test("updates the current bucket", () => {
  const first = {
    ...base,
    price: 100,
    ts: "2026-11-11T10:00:00.100Z",
  };
  const open = createOpenBar(first, bucketStartMs(Date.parse(first.ts)));
  const result = applyTick(open, {
    ...base,
    price: 105,
    volume: 5,
    ts: "2026-11-11T10:00:00.800Z",
  });
  assert.equal(result.kind, "update");
  if (result.kind !== "update") return;
  assert.equal(result.bar.high, 105);
  assert.equal(result.bar.close, 105);
  assert.equal(result.bar.volume, 15);
});

test("rolls when the bucket advances", () => {
  const open = createOpenBar(
    { ...base, price: 100, ts: "2026-11-11T10:00:00.100Z" },
    Date.parse("2026-11-11T10:00:00.000Z")
  );
  const result = applyTick(open, {
    ...base,
    price: 110,
    ts: "2026-11-11T10:00:01.050Z",
  });
  assert.equal(result.kind, "roll");
  if (result.kind !== "roll") return;
  assert.equal(result.previous.close, 100);
  assert.equal(result.bar.startTs, Date.parse("2026-11-11T10:00:01.000Z"));
  assert.equal(result.bar.open, 110);
});

test("marks older buckets as late", () => {
  const open = createOpenBar(
    { ...base, price: 100, ts: "2026-11-11T10:00:01.100Z" },
    Date.parse("2026-11-11T10:00:01.000Z")
  );
  const result = applyTick(open, {
    ...base,
    price: 99,
    ts: "2026-11-11T10:00:00.500Z",
  });
  assert.equal(result.kind, "late");
  if (result.kind !== "late") return;
  assert.equal(result.bucketStartTs, Date.parse("2026-11-11T10:00:00.000Z"));
});

test("selects idle bars after the grace window", () => {
  const bar = createOpenBar(
    { ...base, price: 100, ts: "2026-11-11T10:00:00.100Z" },
    Date.parse("2026-11-11T10:00:00.000Z")
  );
  const now = Date.parse("2026-11-11T10:00:01.300Z");
  const idle = selectIdleBars([bar], now, 1000, 250);
  assert.equal(idle.length, 1);

  const stillOpen = selectIdleBars(
    [bar],
    Date.parse("2026-11-11T10:00:01.100Z"),
    1000,
    250
  );
  assert.equal(stillOpen.length, 0);
});
