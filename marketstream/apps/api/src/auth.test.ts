import assert from "node:assert/strict";
import test from "node:test";
import {
  countUserSessions,
  createToken,
  enforceSessionCap,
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

test("enforceSessionCap evicts lowest-TTL sessions first", async () => {
  const userId = "11111111-1111-1111-1111-111111111111";
  const sessions = new Map<string, number>([
    ["auth:session:old", 100],
    ["auth:session:mid", 500],
    ["auth:session:new", 900],
  ]);
  const index = new Set<string>(["old", "mid", "new"]);
  const deleted: string[] = [];

  const redis = {
    smembers: async () => [...index],
    exists: async (key: string) => (sessions.has(key) ? 1 : 0),
    ttl: async (key: string) => sessions.get(key) ?? -2,
    multi() {
      const ops: Array<() => void> = [];
      return {
        srem(_key: string, token: string) {
          ops.push(() => {
            index.delete(token);
          });
          return this;
        },
        del(key: string) {
          ops.push(() => {
            sessions.delete(key);
            deleted.push(key);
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

  const count = await enforceSessionCap(redis as never, userId, 2);
  assert.equal(count, 2);
  assert.deepEqual(deleted, ["auth:session:old"]);
  assert.equal(index.has("old"), false);
  assert.equal(index.has("mid"), true);
  assert.equal(index.has("new"), true);
});
