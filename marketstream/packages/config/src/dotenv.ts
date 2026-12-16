import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Load KEY=VALUE pairs from the first existing .env candidate.
 * Existing process.env values win (shell/CI overrides file).
 */
export function loadDotEnv(options?: {
  cwd?: string;
  filePath?: string;
}): string | null {
  if (process.env.MARKETSTREAM_SKIP_DOTENV === "1") {
    return null;
  }

  const cwd = options?.cwd ?? process.cwd();
  const candidates = [
    options?.filePath,
    process.env.MARKETSTREAM_ENV_FILE,
    resolve(cwd, ".env"),
    resolve(cwd, "../.env"),
    resolve(cwd, "../../.env"),
  ].filter((value): value is string => Boolean(value));

  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) return null;

  const text = readFileSync(path, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
  return path;
}
