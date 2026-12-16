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
