import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MetricsRegistry } from "./index.js";

describe("Counter.get / totalsBy", () => {
  it("returns zero for unseen labels and increments", () => {
    const reg = new MetricsRegistry();
    const c = reg.counter("t", "test");
    assert.equal(c.get({ reason: "invalid" }), 0);
    c.inc({ reason: "invalid" }, 2);
    assert.equal(c.get({ reason: "invalid" }), 2);
  });

  it("groups totals by a single label", () => {
    const reg = new MetricsRegistry();
    const c = reg.counter("t", "test");
    c.inc({ reason: "invalid" }, 3);
    c.inc({ reason: "rate_limit" });
    c.inc({ reason: "invalid" }, 2);
    assert.deepEqual(c.totalsBy("reason"), {
      invalid: 5,
      rate_limit: 1,
    });
  });
});
