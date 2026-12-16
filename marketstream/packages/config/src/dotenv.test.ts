import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadDotEnv } from "./dotenv.js";

test("loads missing keys from .env without overriding existing env", () => {
  const dir = mkdtempSync(join(tmpdir(), "marketstream-dotenv-"));
  const previousSkip = process.env.MARKETSTREAM_SKIP_DOTENV;
  const previousCustom = process.env.MARKETSTREAM_TEST_DOTENV_KEY;
  const previousExisting = process.env.MARKETSTREAM_TEST_EXISTING;

  try {
    delete process.env.MARKETSTREAM_SKIP_DOTENV;
    delete process.env.MARKETSTREAM_TEST_DOTENV_KEY;
    process.env.MARKETSTREAM_TEST_EXISTING = "from-shell";

    writeFileSync(
      join(dir, ".env"),
      [
        "# comment",
        "MARKETSTREAM_TEST_DOTENV_KEY=from-file",
        "MARKETSTREAM_TEST_EXISTING=from-file",
        "",
      ].join("\n")
    );

    const path = loadDotEnv({ cwd: dir });
    assert.equal(path, join(dir, ".env"));
    assert.equal(process.env.MARKETSTREAM_TEST_DOTENV_KEY, "from-file");
    assert.equal(process.env.MARKETSTREAM_TEST_EXISTING, "from-shell");
  } finally {
    if (previousSkip === undefined) delete process.env.MARKETSTREAM_SKIP_DOTENV;
    else process.env.MARKETSTREAM_SKIP_DOTENV = previousSkip;
    if (previousCustom === undefined) {
      delete process.env.MARKETSTREAM_TEST_DOTENV_KEY;
    } else {
      process.env.MARKETSTREAM_TEST_DOTENV_KEY = previousCustom;
    }
    if (previousExisting === undefined) {
      delete process.env.MARKETSTREAM_TEST_EXISTING;
    } else {
      process.env.MARKETSTREAM_TEST_EXISTING = previousExisting;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
