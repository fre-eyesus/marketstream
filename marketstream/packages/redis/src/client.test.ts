import assert from "node:assert/strict";
import test from "node:test";
import { isRedisPong } from "./client.js";

test("isRedisPong accepts PONG strings case-insensitively", () => {
  assert.equal(isRedisPong("PONG"), true);
  assert.equal(isRedisPong("pong"), true);
  assert.equal(isRedisPong("Pong"), true);
  assert.equal(isRedisPong("NO"), false);
  assert.equal(isRedisPong(""), false);
  assert.equal(isRedisPong(null), false);
});

test("isRedisPong accepts subscriber-mode array replies", () => {
  assert.equal(isRedisPong(["pong", ""]), true);
  assert.equal(isRedisPong(["PONG"]), true);
  assert.equal(isRedisPong(["err", ""]), false);
  assert.equal(isRedisPong([]), false);
  assert.equal(isRedisPong([1]), false);
});
