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
```

## Commits

Prefer small, focused commits (one feature or fix each). Do not commit secrets, `.env`, or `*.tsbuildinfo`.

## Docs

Update `docs/api.md`, `docs/reliability.md`, and `CHANGELOG.md` when behavior changes.
