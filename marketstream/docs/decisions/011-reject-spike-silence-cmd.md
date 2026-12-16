# 011 Canonical reject-spike mute via `/meta.rejectSpikeSilenceCmd`

## Status

Accepted

## Context

`MarketStreamIngestionRejectSpike` needs a one-line mute command during load
drills. The same string lived in Prometheus `silence_cmd`, `packages/shared`,
the web `silence-cmd.ts` fallback, Grafana markdown, and the ops runbook.
Operators asked which surface was authoritative when copy drifted.

## Decision

Treat API `GET /meta` → `rejectSpikeSilenceCmd` as the **canonical** mute
command for demos and drills. Keep Prometheus `silence_cmd` and the shared
constant in lockstep (asserted by `smoke:apps`). Prefer:

1. Dashboard **Copy silence_cmd** (loads `/meta`, falls back to the shared constant)
2. `pnpm meta:silence-cmd` (prints `/meta`; optional offline fallback from shared)
3. `pnpm am:silence create …` only when pasting the same string by hand

Grafana Platform SLI silence UX and the runbook table point at `/meta` first.

## Consequences

- OpenAPI `Meta` schema documents `rejectSpikeSilenceCmd`.
- Offline shells can still mute via `META_SILENCE_FALLBACK=1 pnpm meta:silence-cmd`
  or the shared constant without waiting on API readiness.
- Adding a new alert mute path should follow the same `/meta` + smoke parity
  pattern rather than inventing a second source of truth.
