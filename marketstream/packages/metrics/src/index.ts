import http from "node:http";
import {
  runReadinessChecks,
  type ReadinessProbe,
  type ReadinessReport,
} from "@marketstream/shared";

type Labels = Record<string, string>;

function labelsKey(labels: Labels): string {
  return Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}="${v}"`)
    .join(",");
}

class Counter {
  private values = new Map<string, number>();

  constructor(public readonly name: string, public readonly help: string) {}

  inc(labels: Labels = {}, by = 1): void {
    const key = labelsKey(labels);
    this.values.set(key, (this.values.get(key) ?? 0) + by);
  }

  /** Current value for an exact label set (0 when unseen). */
  get(labels: Labels = {}): number {
    return this.values.get(labelsKey(labels)) ?? 0;
  }

  /**
   * Sum values grouped by one label name (e.g. reason → counts).
   * Series missing the label are skipped.
   */
  totalsBy(label: string): Record<string, number> {
    const out: Record<string, number> = {};
    const re = new RegExp(`(?:^|,)${label}="([^"]*)"`);
    for (const [key, value] of this.values) {
      const match = key.match(re);
      if (!match) continue;
      const name = match[1] ?? "";
      out[name] = (out[name] ?? 0) + value;
    }
    return out;
  }

  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    for (const [key, value] of this.values) {
      lines.push(key ? `${this.name}{${key}} ${value}` : `${this.name} ${value}`);
    }
    return lines.join("\n");
  }
}

class Gauge {
  private values = new Map<string, number>();

  constructor(public readonly name: string, public readonly help: string) {}

  set(labels: Labels, value: number): void {
    this.values.set(labelsKey(labels), value);
  }

  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} gauge`];
    for (const [key, value] of this.values) {
      lines.push(key ? `${this.name}{${key}} ${value}` : `${this.name} ${value}`);
    }
    return lines.join("\n");
  }
}

export class MetricsRegistry {
  private counters: Counter[] = [];
  private gauges: Gauge[] = [];

  counter(name: string, help: string): Counter {
    const c = new Counter(name, help);
    this.counters.push(c);
    return c;
  }

  gauge(name: string, help: string): Gauge {
    const g = new Gauge(name, help);
    this.gauges.push(g);
    return g;
  }

  render(): string {
    return [...this.counters, ...this.gauges].map((m) => m.render()).join("\n\n") + "\n";
  }
}

export type StatusServerOptions = {
  service: string;
  probes?: ReadinessProbe[];
  /** Extra liveness fields merged into /health */
  healthExtras?: () => Record<string, unknown>;
};

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown
): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

export function startMetricsServer(
  registry: MetricsRegistry,
  port: number,
  options?: StatusServerOptions
): http.Server {
  const service = options?.service ?? "marketstream";

  const server = http.createServer(async (req, res) => {
    const url = req.url ?? "/";

    if (url === "/metrics") {
      res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4" });
      res.end(registry.render());
      return;
    }

    if (url === "/health" || url.startsWith("/health?")) {
      sendJson(res, 200, {
        ok: true,
        service,
        ...(options?.healthExtras?.() ?? {}),
      });
      return;
    }

    if (url === "/ready" || url.startsWith("/ready?")) {
      const report: ReadinessReport = await runReadinessChecks(
        service,
        options?.probes ?? []
      );
      sendJson(res, report.ok ? 200 : 503, report);
      return;
    }

    res.writeHead(404);
    res.end();
  });
  server.listen(port);
  return server;
}

export type { Counter, Gauge };
