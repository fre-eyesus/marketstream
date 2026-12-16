import assert from "node:assert/strict";
import test from "node:test";
import {
  checkPlatformReady,
  parsePlatformReadyUrls,
  runReadinessChecks,
} from "./readiness.js";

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

test("parsePlatformReadyUrls accepts name=url and bare URLs", () => {
  const targets = parsePlatformReadyUrls(
    "ingestion=http://localhost:3003/ready, http://localhost:9102/ready"
  );
  assert.equal(targets.length, 2);
  assert.equal(targets[0]?.name, "ingestion");
  assert.equal(targets[0]?.url, "http://localhost:3003/ready");
  assert.equal(targets[1]?.url, "http://localhost:9102/ready");
});

test("checkPlatformReady aggregates HTTP ready JSON", async () => {
  const report = await checkPlatformReady(
    [
      { name: "a", url: "http://a/ready" },
      { name: "b", url: "http://b/ready" },
    ],
    {
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("a/ready")) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: false }), { status: 503 });
      },
    }
  );
  assert.equal(report.ok, false);
  assert.equal(report.dependencies.find((d) => d.name === "a")?.ok, true);
  assert.equal(report.dependencies.find((d) => d.name === "b")?.ok, false);
});
