/**
 * Optional Prometheus scrape of ingestion reject counters for CORS-free /meta.
 * Empty PROMETHEUS_URL disables the enrichment (dashboard can still poll ingestion /health).
 */

export type IngestRejectsSnapshot = {
  byReason: Record<string, number>;
  source: "prometheus";
  scrapedAt: string;
};

type PromQueryResponse = {
  status?: string;
  data?: {
    resultType?: string;
    result?: Array<{
      metric?: Record<string, string>;
      value?: [number, string];
    }>;
  };
};

/** Prefer compose job; fall back to host scrape without double-counting. */
export const INGEST_REJECTS_PROMQL =
  "max by (reason) (marketstream_ingestion_ticks_rejected_total)";

export function parseIngestRejectsFromProm(
  payload: unknown
): Record<string, number> | null {
  if (!payload || typeof payload !== "object") return null;
  const body = payload as PromQueryResponse;
  if (body.status !== "success" || !Array.isArray(body.data?.result)) {
    return null;
  }
  const byReason: Record<string, number> = {};
  for (const row of body.data.result) {
    const reason = row.metric?.reason;
    const raw = row.value?.[1];
    if (!reason || typeof raw !== "string") continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) continue;
    byReason[reason] = Math.floor(n);
  }
  return byReason;
}

export async function fetchIngestRejectsFromPrometheus(
  prometheusUrl: string,
  options?: { timeoutMs?: number; fetchFn?: typeof fetch }
): Promise<IngestRejectsSnapshot | null> {
  const base = prometheusUrl.trim().replace(/\/+$/, "");
  if (!base) return null;

  const timeoutMs = options?.timeoutMs ?? 1500;
  const fetchFn = options?.fetchFn ?? fetch;
  const url = new URL("/api/v1/query", `${base}/`);
  url.searchParams.set("query", INGEST_REJECTS_PROMQL);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url.toString(), { signal: ctrl.signal });
    if (!res.ok) return null;
    const json: unknown = await res.json();
    const byReason = parseIngestRejectsFromProm(json);
    if (!byReason) return null;
    return {
      byReason,
      source: "prometheus",
      scrapedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
