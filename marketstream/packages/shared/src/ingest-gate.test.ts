import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clientIpFromHeaders,
  isApiKeyValid,
  isIpAllowed,
  normalizeIp,
  parseIpAllowlist,
  readIngestApiKey,
} from "./ingest-gate.js";

describe("parseIpAllowlist", () => {
  it("returns null when unset or blank", () => {
    assert.equal(parseIpAllowlist(undefined), null);
    assert.equal(parseIpAllowlist(""), null);
    assert.equal(parseIpAllowlist("  ,  "), null);
  });

  it("parses comma-separated IPs", () => {
    const set = parseIpAllowlist("127.0.0.1, ::1, 10.0.0.5");
    assert.ok(set);
    assert.equal(set!.size, 3);
    assert.ok(set!.has("127.0.0.1"));
    assert.ok(set!.has("::1"));
  });
});

describe("normalizeIp", () => {
  it("strips IPv6-mapped IPv4 and brackets", () => {
    assert.equal(normalizeIp("::ffff:127.0.0.1"), "127.0.0.1");
    assert.equal(normalizeIp("[::1]"), "::1");
    assert.equal(normalizeIp("10.0.0.2:443"), "10.0.0.2");
  });
});

describe("clientIpFromHeaders / isIpAllowed", () => {
  it("prefers first X-Forwarded-For hop", () => {
    assert.equal(
      clientIpFromHeaders("203.0.113.9, 10.0.0.1", "127.0.0.1"),
      "203.0.113.9"
    );
  });

  it("allows all when allowlist is null", () => {
    assert.equal(isIpAllowed("8.8.8.8", null), true);
  });

  it("enforces allowlist", () => {
    const allow = parseIpAllowlist("127.0.0.1,10.0.0.1");
    assert.equal(isIpAllowed("127.0.0.1", allow), true);
    assert.equal(isIpAllowed("::ffff:10.0.0.1", allow), true);
    assert.equal(isIpAllowed("9.9.9.9", allow), false);
  });
});

describe("readIngestApiKey / isApiKeyValid", () => {
  it("reads X-API-Key first", () => {
    assert.equal(
      readIngestApiKey({
        "x-api-key": "secret-a",
        authorization: "Bearer other",
      }),
      "secret-a"
    );
  });

  it("falls back to Bearer", () => {
    assert.equal(
      readIngestApiKey({ authorization: "Bearer secret-b" }),
      "secret-b"
    );
    assert.equal(readIngestApiKey({ authorization: "Basic x" }), null);
  });

  it("disables gate when expected key is empty", () => {
    assert.equal(isApiKeyValid(null, ""), true);
    assert.equal(isApiKeyValid(null, undefined), true);
  });

  it("requires exact match when expected is set", () => {
    assert.equal(isApiKeyValid("tok", "tok"), true);
    assert.equal(isApiKeyValid("tok", " other "), false);
    assert.equal(isApiKeyValid(null, "tok"), false);
  });
});
