# Database

TimescaleDB hypertables:

- `ticks` — partitioned on `ts`; index `(symbol, ts DESC)` for history queries
- `bars` — partitioned on `start_ts`, PK `(symbol, interval, start_ts)`
- `alert_triggers` — partitioned on `ts`; unique `(alert_id, ts)` for emit dedupe

Relational tables:

- `instruments`
- `users`
- `alert_rules`

Idempotency / claim tables (not hypertables):

- `tick_ingest_applies` — PK `tick_key` (`tickApplyKey`); one Timescale tick row per key
- `bar_tick_applies` — PK `tick_key`; one bar volume apply per key (open/update/roll/late)

Apply with `pnpm migrate` (or Compose `bootstrap` under `--profile apps`).
