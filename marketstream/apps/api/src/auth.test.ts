import assert from "node:assert/strict";
import test from "node:test";
import { createToken, readBearerToken } from "./auth.js";

test("createToken returns opaque non-empty tokens", () => {
  const a = createToken();
  const b = createToken();
  assert.ok(a.length >= 32);
  assert.notEqual(a, b);
});

test("readBearerToken parses Authorization header", () => {
  assert.equal(
    readBearerToken({
      headers: { authorization: "Bearer abc.def" },
    } as never),
    "abc.def"
  );
  assert.equal(
    readBearerToken({ headers: { authorization: "Basic x" } } as never),
    null
  );
  assert.equal(readBearerToken({ headers: {} } as never), null);
});
