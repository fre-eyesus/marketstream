import assert from "node:assert/strict";
import test from "node:test";
import { createToken, readBearerToken, sessionToUser } from "./auth.js";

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

test("sessionToUser maps session record fields", () => {
  const user = sessionToUser({
    userId: "11111111-1111-1111-1111-111111111111",
    email: "demo@marketstream.local",
    displayName: "Demo",
    createdAt: "2024-01-01T00:00:00.000Z",
  });
  assert.equal(user.id, "11111111-1111-1111-1111-111111111111");
  assert.equal(user.email, "demo@marketstream.local");
  assert.equal(user.displayName, "Demo");
});
