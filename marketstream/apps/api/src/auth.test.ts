import assert from "node:assert/strict";
import test from "node:test";
import {
  countUserSessions,
  createToken,
  readBearerToken,
  sessionToUser,
} from "./auth.js";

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

test("countUserSessions prunes stale index members", async () => {
  const userId = "11111111-1111-1111-1111-111111111111";
  const live = "live-token";
  const dead = "dead-token";
  const sessions = new Map<string, string>([
    [`auth:session:${live}`, "{}"],
  ]);
  const index = new Set<string>([live, dead]);
  const srems: string[] = [];

  const redis = {
    smembers: async () => [...index],
    exists: async (key: string) => (sessions.has(key) ? 1 : 0),
    multi() {
      const ops: Array<() => void> = [];
      return {
        srem(_key: string, token: string) {
          ops.push(() => {
            index.delete(token);
            srems.push(token);
          });
          return this;
        },
        async exec() {
          for (const op of ops) op();
          return [];
        },
      };
    },
  };

  const count = await countUserSessions(redis as never, userId);
  assert.equal(count, 1);
  assert.deepEqual(srems, [dead]);
  assert.equal(index.has(live), true);
  assert.equal(index.has(dead), false);
});
