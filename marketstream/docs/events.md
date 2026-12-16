# Events

## Kafka topics

| Topic | Key | Payload |
|-------|-----|---------|
| `market.ticks` | symbol | `Tick` |
| `market.bars` | symbol | `Bar` |
| `market.alerts` | symbol | `AlertTriggered` |

Delivery is **at-least-once**. Consumers claim work where double-apply would corrupt state:

- Processor: `tick_ingest_applies` + `bar_tick_applies` (`tickApplyKey`)
- Alert worker: unique `(alert_id, ts)` on trigger inserts

## Redis channels

| Channel | Payload |
|---------|---------|
| `channel:ticks` | `Tick` |
| `channel:bars` | `Bar` |
| `channel:alerts` | `AlertTriggered` |

Hot keys: `tick:last:*` (TTL via `LAST_TICK_TTL_SEC`), `bar:last:*` (TTL via `LAST_BAR_TTL_SEC`), `bar:open:*` (TTL via `OPEN_BAR_TTL_SEC`), `alert:last-price:*`, `auth:session:*`.

Schemas live in `@marketstream/schemas`.
