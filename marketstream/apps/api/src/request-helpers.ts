/**
 * Attach `requestId` to error JSON bodies when the caller omitted it.
 * Success bodies and bodies that already include `requestId` are unchanged.
 */
export function attachRequestIdToErrorBody(
  status: number,
  body: unknown,
  requestId: string | undefined
): unknown {
  if (
    status >= 400 &&
    body &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    !("requestId" in (body as Record<string, unknown>)) &&
    typeof requestId === "string" &&
    requestId.length > 0
  ) {
    return { ...(body as Record<string, unknown>), requestId };
  }
  return body;
}

export type PlatformMetricUpdate = {
  /** Gauge value to publish, or null to leave the gauge untouched. */
  ready: 0 | 1 | null;
  /** Whether to increment the failure counter. */
  incFailure: boolean;
};

/**
 * Decide how `/platform/ready` should update Prometheus gauges.
 * During cold-start grace, failed checks stay silent (no ready=0 / failures).
 * Success always publishes ready=1 so scrapers see recovery immediately.
 */
export function platformReadyMetricUpdate(
  reportOk: boolean,
  inColdStart: boolean
): PlatformMetricUpdate {
  if (reportOk) {
    return { ready: 1, incFailure: false };
  }
  if (inColdStart) {
    return { ready: null, incFailure: false };
  }
  return { ready: 0, incFailure: true };
}

export function isWithinColdStartGrace(
  processStartedAtMs: number,
  graceMs: number,
  nowMs: number = Date.now()
): boolean {
  return nowMs - processStartedAtMs < graceMs;
}

/** Whole seconds of cold-start grace still remaining (0 when expired). */
export function coldStartGraceRemainingSec(
  processStartedAtMs: number,
  graceMs: number,
  nowMs: number = Date.now()
): number {
  if (graceMs <= 0) return 0;
  const remainingMs = processStartedAtMs + graceMs - nowMs;
  return Math.max(0, Math.ceil(remainingMs / 1000));
}
