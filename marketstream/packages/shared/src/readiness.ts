export type DependencyCheck = {
  name: string;
  ok: boolean;
  latencyMs: number;
  error?: string;
};

export type ReadinessReport = {
  ok: boolean;
  service: string;
  checkedAt: string;
  dependencies: DependencyCheck[];
};

export type ReadinessProbe = {
  name: string;
  check: () => Promise<void>;
};

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function runReadinessChecks(
  service: string,
  probes: ReadinessProbe[],
  options?: { timeoutMs?: number }
): Promise<ReadinessReport> {
  const timeoutMs = options?.timeoutMs ?? 2000;
  const dependencies: DependencyCheck[] = [];

  for (const probe of probes) {
    const started = Date.now();
    try {
      await withTimeout(probe.check(), timeoutMs, probe.name);
      dependencies.push({
        name: probe.name,
        ok: true,
        latencyMs: Date.now() - started,
      });
    } catch (error) {
      dependencies.push({
        name: probe.name,
        ok: false,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    ok: dependencies.every((dep) => dep.ok),
    service,
    checkedAt: new Date().toISOString(),
    dependencies,
  };
}

export type PlatformTarget = {
  name: string;
  url: string;
};

export type PlatformDependencyCheck = DependencyCheck & {
  url: string;
  status?: number;
};

export type PlatformReadinessReport = {
  ok: boolean;
  service: string;
  checkedAt: string;
  dependencies: PlatformDependencyCheck[];
};

/** Parse `name=url` or bare URL entries from PLATFORM_READY_URLS. */
export function parsePlatformReadyUrls(raw: string): PlatformTarget[] {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const eq = part.indexOf("=");
      if (eq > 0) {
        return {
          name: part.slice(0, eq).trim(),
          url: part.slice(eq + 1).trim(),
        };
      }
      try {
        const host = new URL(part).hostname || part;
        return { name: host, url: part };
      } catch {
        return { name: part, url: part };
      }
    })
    .filter((target) => target.url.length > 0);
}

/**
 * Aggregate HTTP `/ready` (or any JSON `{ ok: boolean }`) checks across services.
 */
export async function checkPlatformReady(
  targets: PlatformTarget[],
  options?: { timeoutMs?: number; fetchImpl?: typeof fetch }
): Promise<PlatformReadinessReport> {
  const timeoutMs = options?.timeoutMs ?? 2000;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const dependencies: PlatformDependencyCheck[] = [];

  for (const target of targets) {
    const started = Date.now();
    try {
      const response = await withTimeout(
        fetchImpl(target.url, {
          headers: { Accept: "application/json" },
        }),
        timeoutMs,
        target.name
      );
      const status = response.status;
      let bodyOk = response.ok;
      try {
        const body = (await response.json()) as { ok?: boolean };
        if (typeof body.ok === "boolean") {
          bodyOk = body.ok;
        }
      } catch {
        // non-JSON ready endpoints still count via HTTP status
      }
      dependencies.push({
        name: target.name,
        url: target.url,
        ok: bodyOk,
        latencyMs: Date.now() - started,
        status,
        ...(bodyOk
          ? {}
          : { error: `ready check failed (HTTP ${status})` }),
      });
    } catch (error) {
      dependencies.push({
        name: target.name,
        url: target.url,
        ok: false,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    ok: dependencies.length > 0 && dependencies.every((dep) => dep.ok),
    service: "platform",
    checkedAt: new Date().toISOString(),
    dependencies,
  };
}
