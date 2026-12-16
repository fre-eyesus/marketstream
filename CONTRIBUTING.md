# Contributing

## Layout

Application code lives under `marketstream/`. Root workflows are in `.github/workflows/`.

## Setup

```bash
cd marketstream
pnpm install
pnpm build:packages
pnpm infra:up
pnpm bootstrap
```

## Checks

```bash
pnpm check                                # typecheck + unit tests
RUN_INTEGRATION=1 pnpm test:integration   # requires infra
pnpm smoke                                # requires running services
pnpm smoke:apps                           # compose/config (+ live if API up)
pnpm smoke:ingest-gate                    # API-key gate hygiene (+ live if up)
pnpm drill:ingest-gate                    # disposable-key live gate-on drill (Compose)
DRILL_SKIP_SIMULATOR=1 pnpm drill:ingest-gate  # ingestion-only (matches nightly CI)
pnpm am:silence                           # Alertmanager drill silences
pnpm drill:am-silence                     # create→expire silence against live AM
pnpm meta:silence-cmd                     # print GET /meta rejectSpikeSilenceCmd
META_SILENCE_FALLBACK=1 pnpm meta:silence-cmd  # offline shared-constant fallback
pnpm obs:recreate                         # refresh Prom/Grafana/AM mounts
```

Nightly ops (`.github/workflows/nightly-ops.yml`) runs static smoke helpers plus
ephemeral Compose drills: Alertmanager `drill:am-silence` and ingest-gate
(`DRILL_SKIP_SIMULATOR=1`). Trigger manually via `workflow_dispatch` when iterating
on gate/drill scripts. After Dependabot docker bumps for prometheus/alertmanager/
grafana, re-run nightly drills as noted in `.github/dependabot.yml`.

Prefer scoped rebuilds (`apps:rebuild:ui` / `ingestion` / `simulator`); skip
`apps:rebuild:pipeline` unless processor, websocket, or alert-worker changed.

## Commits

Prefer small, focused commits (one feature or fix each). Do not commit secrets, `.env`, or `*.tsbuildinfo`.

Authorship should be sole: **Fireweld Tesfaye** (`freyesus12@gmail.com`). Do not add `Co-authored-by` trailers for Cursor / Grok Build / `cursoragent`.

This repo uses `.githooks/` (set locally with `git config core.hooksPath .githooks`). The `prepare-commit-msg` hook strips Cursor-related co-author trailers automatically.

## Docs

Update `docs/api.md`, `docs/reliability.md`, and `CHANGELOG.md` when behavior changes.
