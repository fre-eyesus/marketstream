# 006 Tick apply claims

## Status

Accepted

## Context

Kafka delivery is at-least-once. Redelivering the same tick used to inflate
open-bar and late-merge volume, and could insert duplicate Timescale tick rows.

## Decision

Deduplicate bar mutations and tick inserts with stable `tickApplyKey` claims:

- `tick_ingest_applies` — one Timescale tick row per key
- `bar_tick_applies` — one bar volume apply per key (open/update/roll/late)

Claims are released if the following write fails so a Kafka retry can succeed.

## Consequences

Identical symbol/ts/source/price/volume ticks collapse to one apply. Legitimate
distinct ticks that collide on that fingerprint are extremely unlikely for this
MVP feed and are accepted as a trade-off versus adding producer-side tick IDs.
