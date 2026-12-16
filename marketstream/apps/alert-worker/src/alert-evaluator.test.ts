import assert from "node:assert/strict";
import test from "node:test";
import { shouldTrigger } from "./alert-evaluator.js";
import type { AlertRule } from "@marketstream/schemas";

const rule = (condition: AlertRule["condition"], threshold = 100): AlertRule => ({
  id: "11111111-1111-1111-1111-111111111111",
  userId: "22222222-2222-2222-2222-222222222222",
  symbol: "AAPL",
  condition,
  threshold,
  active: true,
  createdAt: "2026-11-11T10:00:00.000Z",
});

test("does not trigger without a previous price", () => {
  assert.equal(shouldTrigger(rule("above"), 101, undefined), false);
});

test("above triggers only on the crossing edge", () => {
  assert.equal(shouldTrigger(rule("above"), 101, 99), true);
  assert.equal(shouldTrigger(rule("above"), 102, 101), false);
});

test("below triggers only on the crossing edge", () => {
  assert.equal(shouldTrigger(rule("below"), 99, 101), true);
  assert.equal(shouldTrigger(rule("below"), 98, 99), false);
});

test("crosses fires in either direction", () => {
  assert.equal(shouldTrigger(rule("crosses"), 100, 99), true);
  assert.equal(shouldTrigger(rule("crosses"), 99, 101), true);
  assert.equal(shouldTrigger(rule("crosses"), 101, 102), false);
});

test("staying at/through the threshold does not re-fire", () => {
  assert.equal(shouldTrigger(rule("above"), 100, 100), false);
  assert.equal(shouldTrigger(rule("below"), 100, 100), false);
  assert.equal(shouldTrigger(rule("above"), 100, 99), true);
  assert.equal(shouldTrigger(rule("below"), 100, 101), true);
});

test("inactive rules never fire", () => {
  const inactive = { ...rule("above"), active: false };
  assert.equal(shouldTrigger(inactive, 101, 99), false);
});
