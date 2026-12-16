import assert from "node:assert/strict";
import test from "node:test";
import {
  fetchIngestRejectsFromPrometheus,
  parseIngestRejectsFromProm,
} from "./prometheus-rejects.js";

test("parseIngestRejectsFromProm maps reason → floor count", () => {
  const byReason = parseIngestRejectsFromProm({
    status: "success",
    data: {
      resultType: "vector",
      result: [
        {
          metric: { reason: "invalid" },
          value: [1, "105.7"],
        },
        {
          metric: { reason: "rate_limit" },
          value: [1, "238"],
        },
        {
          metric: { reason: "bad" },
          value: [1, "nope"],
        },
      ],
    },
  });
  assert.deepEqual(byReason, { invalid: 105, rate_limit: 238 });
});

test("parseIngestRejectsFromProm rejects non-success payloads", () => {
  assert.equal(parseIngestRejectsFromProm(null), null);
  assert.equal(parseIngestRejectsFromProm({ status: "error" }), null);
  assert.equal(
    parseIngestRejectsFromProm({ status: "success", data: {} }),
    null
  );
});

test("fetchIngestRejectsFromPrometheus returns null when URL empty", async () => {
  assert.equal(await fetchIngestRejectsFromPrometheus(""), null);
  assert.equal(await fetchIngestRejectsFromPrometheus("   "), null);
});

test("fetchIngestRejectsFromPrometheus scrapes via fetchFn", async () => {
  const snap = await fetchIngestRejectsFromPrometheus("http://prom.example", {
    fetchFn: async (input) => {
      const href = String(input);
      assert.match(href, /\/api\/v1\/query\?/);
      assert.match(href, /marketstream_ingestion_ticks_rejected_total/);
      return new Response(
        JSON.stringify({
          status: "success",
          data: {
            resultType: "vector",
            result: [
              { metric: { reason: "unauthorized" }, value: [1, "3"] },
            ],
          },
        }),
        { status: 200 }
      );
    },
  });
  assert.ok(snap);
  assert.equal(snap.source, "prometheus");
  assert.deepEqual(snap.byReason, { unauthorized: 3 });
  assert.ok(snap.scrapedAt);
});

test("fetchIngestRejectsFromPrometheus returns null on HTTP failure", async () => {
  const snap = await fetchIngestRejectsFromPrometheus("http://prom.example", {
    fetchFn: async () => new Response("nope", { status: 503 }),
  });
  assert.equal(snap, null);
});
