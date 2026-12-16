# Benchmarking

With ingestion running:

```bash
BENCH_COUNT=10000 pnpm benchmark
```

Waits for ingestion `/ready`, then POSTs synthetic ticks to `/ticks` (concurrent workers) and reports accepted throughput.

```bash
BENCH_COUNT=10000 BENCH_CONCURRENCY=8 pnpm benchmark
```
