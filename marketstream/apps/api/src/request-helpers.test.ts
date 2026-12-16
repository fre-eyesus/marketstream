import assert from "node:assert/strict";
import test from "node:test";
import {
  attachRequestIdToErrorBody,
  coldStartGraceRemainingSec,
  isWithinColdStartGrace,
  platformReadyMetricUpdate,
} from "./request-helpers.js";

test("attachRequestIdToErrorBody adds requestId on 4xx/5xx when missing", () => {
  assert.deepEqual(
    attachRequestIdToErrorBody(404, { error: "Not found" }, "req-1"),
    { error: "Not found", requestId: "req-1" }
  );
  assert.deepEqual(
    attachRequestIdToErrorBody(500, { error: "boom" }, "abc"),
    { error: "boom", requestId: "abc" }
  );
});

test("attachRequestIdToErrorBody leaves success and explicit requestId alone", () => {
  assert.deepEqual(
    attachRequestIdToErrorBody(200, { ok: true }, "req-1"),
    { ok: true }
  );
  assert.deepEqual(
    attachRequestIdToErrorBody(401, { error: "nope", requestId: "kept" }, "other"),
    { error: "nope", requestId: "kept" }
  );
  assert.deepEqual(
    attachRequestIdToErrorBody(404, { error: "Not found" }, undefined),
    { error: "Not found" }
  );
  assert.deepEqual(
    attachRequestIdToErrorBody(404, { error: "Not found" }, ""),
    { error: "Not found" }
  );
  assert.deepEqual(attachRequestIdToErrorBody(400, ["x"], "r"), ["x"]);
  assert.equal(attachRequestIdToErrorBody(400, null, "r"), null);
});

test("platformReadyMetricUpdate suppresses not-ready during cold start", () => {
  assert.deepEqual(platformReadyMetricUpdate(false, true), {
    ready: null,
    incFailure: false,
  });
  assert.deepEqual(platformReadyMetricUpdate(false, false), {
    ready: 0,
    incFailure: true,
  });
  assert.deepEqual(platformReadyMetricUpdate(true, true), {
    ready: 1,
    incFailure: false,
  });
  assert.deepEqual(platformReadyMetricUpdate(true, false), {
    ready: 1,
    incFailure: false,
  });
});

test("isWithinColdStartGrace respects grace window", () => {
  const started = 1_000_000;
  assert.equal(isWithinColdStartGrace(started, 120_000, started + 1), true);
  assert.equal(isWithinColdStartGrace(started, 120_000, started + 119_999), true);
  assert.equal(isWithinColdStartGrace(started, 120_000, started + 120_000), false);
  assert.equal(isWithinColdStartGrace(started, 0, started), false);
});

test("coldStartGraceRemainingSec counts down to zero", () => {
  const started = 1_000_000;
  assert.equal(coldStartGraceRemainingSec(started, 120_000, started), 120);
  assert.equal(coldStartGraceRemainingSec(started, 120_000, started + 1), 120);
  assert.equal(
    coldStartGraceRemainingSec(started, 120_000, started + 60_001),
    60
  );
  assert.equal(
    coldStartGraceRemainingSec(started, 120_000, started + 119_001),
    1
  );
  assert.equal(
    coldStartGraceRemainingSec(started, 120_000, started + 120_000),
    0
  );
  assert.equal(coldStartGraceRemainingSec(started, 0, started), 0);
});
