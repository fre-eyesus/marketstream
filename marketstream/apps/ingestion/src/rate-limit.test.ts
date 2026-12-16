import assert from "node:assert/strict";
import test from "node:test";
import { createFixedWindowRateLimiter } from "./rate-limit.js";

test("allows up to the limit inside a window", () => {
  const limiter = createFixedWindowRateLimiter(2, 1000);
  assert.equal(limiter.allow("a", 0), true);
  assert.equal(limiter.allow("a", 10), true);
  assert.equal(limiter.allow("a", 20), false);
});

test("resets after the window elapses", () => {
  const limiter = createFixedWindowRateLimiter(1, 100);
  assert.equal(limiter.allow("b", 0), true);
  assert.equal(limiter.allow("b", 50), false);
  assert.equal(limiter.allow("b", 100), true);
});

test("limit <= 0 disables limiting", () => {
  const limiter = createFixedWindowRateLimiter(0, 1000);
  assert.equal(limiter.allow("c", 0), true);
  assert.equal(limiter.allow("c", 1), true);
});
