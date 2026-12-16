import assert from "node:assert/strict";
import test from "node:test";
import { runReadinessChecks } from "./readiness.js";

test("runReadinessChecks marks ok when all probes pass", async () => {
  const report = await runReadinessChecks("test", [
    { name: "a", check: async () => undefined },
    { name: "b", check: async () => undefined },
  ]);
  assert.equal(report.ok, true);
  assert.equal(report.service, "test");
  assert.equal(report.dependencies.length, 2);
  assert.ok(report.dependencies.every((d) => d.ok));
});

test("runReadinessChecks fails when a probe rejects or times out", async () => {
  const report = await runReadinessChecks(
    "test",
    [
      { name: "ok", check: async () => undefined },
      {
        name: "bad",
        check: async () => {
          throw new Error("down");
        },
      },
      {
        name: "slow",
        check: async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
        },
      },
    ],
    { timeoutMs: 10 }
  );
  assert.equal(report.ok, false);
  assert.equal(report.dependencies.find((d) => d.name === "bad")?.ok, false);
  assert.equal(report.dependencies.find((d) => d.name === "slow")?.ok, false);
  assert.match(
    report.dependencies.find((d) => d.name === "slow")?.error ?? "",
    /timed out/
  );
});
