# Indexer API Load Test Baseline

Load test for `GET /events` on the indexer API (issue #89).
Script: [`tests/load/events.js`](../tests/load/events.js) · Run with `make load-test`.

## Setup

| Parameter | Value |
|---|---|
| Tool | k6 |
| Endpoint | `GET /events` (latest 100 rows, `ORDER BY ledger_seq DESC`) |
| DB pool | 5 connections (`PgPoolOptions::max_connections(5)`) |
| Dataset | `contract_events` seeded with 100k rows (simulated contested vote) |
| Scenario A | 1000 concurrent VUs, 1 request each |
| Scenario B | constant 500 req/s for 60s |

## Targets

| Metric | Target |
|---|---|
| p99 latency @ 500 req/s | < 500 ms |
| Error rate | < 1 % |

## Baseline results

Record each run here so regressions are visible over time. Fill in from the
k6 end-of-test summary (`http_req_duration` p50/p95/p99, `http_req_failed`).

| Date | Commit | Hardware | Scenario | Throughput (req/s) | p50 | p95 | p99 | Error rate | Pass |
|---|---|---|---|---|---|---|---|---|---|
| _pending first run_ | | | A: 1000 concurrent | | | | | | |
| _pending first run_ | | | B: 500 req/s | | | | | | |

Baseline throughput: 500 req/s

> The `Baseline throughput: <value> req/s` line above is parsed by the CI
> regression gate (see below). Update it whenever a new baseline is accepted;
> keep the exact `Baseline throughput: <number> req/s` format so the comparison
> script can read it.

## Automated regression gate (CI)

A scheduled GitHub Actions workflow runs the load test against staging and
fails the job when throughput regresses beyond the configured threshold.

- **Schedule:** runs nightly on `main` (cron schedule) and can be triggered
  manually via `workflow_dispatch`. It targets the staging indexer API, not
  production.
- **Threshold configuration:** the maximum allowed throughput drop is controlled
  by the `LOAD_TEST_MAX_REGRESSION_PCT` environment variable (set in the
  workflow / repository variables). Default: `10` (i.e. a >10 % drop in
  throughput versus the recorded baseline fails the job).
- **How throughput is computed:** the k6 end-of-test summary JSON is read and
  throughput is derived from the `http_reqs` metric as
  `rate = http_reqs.count / test_duration_seconds` (requests per second). This
  value is compared against the `Baseline throughput` recorded above; if the
  measured rate falls below `baseline * (1 - LOAD_TEST_MAX_REGRESSION_PCT / 100)`
  the job exits non-zero and fails.
- **Result storage:** each run uploads its k6 summary JSON and the computed
  throughput as CI artifacts (retained with the workflow run) and appends a row
  to the baseline results table above so results are stored alongside the
  baseline for historical comparison.

## Notes

- `GET /events` is a single indexed query bounded by `LIMIT 100`; with a pool
  of 5 connections, throughput is bounded by query latency × 5. If p99 exceeds
  the target, check for a missing index on `ledger_seq` and consider caching
  the latest page (it only changes when new events are ingested).
- Scenario A intentionally exceeds the pool size to verify requests queue for
  a connection rather than erroring.