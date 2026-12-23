# Indexer API Load Test Baseline

Load tests for the indexer (issue #89 and issue #611).
Scripts: [`tests/load/events.js`](../tests/load/events.js) (API read path) and
[`tests/load/ingestion.js`](../tests/load/ingestion.js) (ingestion path) · Run with `make load-test`.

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

---

# Indexer Ingestion Load Test Baseline

Load test for the indexer ingestion path (issue #611): drives a sustained high
event rate through the ingestion pipeline and asserts that throughput and
ingestion lag stay within SLO.

Script: [`tests/load/ingestion.js`](../tests/load/ingestion.js) · Run with
`make load-test-ingestion` (or `k6 run tests/load/ingestion.js`).

## Setup

| Parameter | Value |
|---|---|
| Tool | k6 |
| Target | Indexer ingestion path (event source → indexer → `contract_events`) |
| Event rate | 500 events/s sustained for 120s (60k events total) |
| Ramp | 10s ramp-up to 500 events/s, 120s steady state, 10s ramp-down |
| Dataset | Fresh `contract_events` table (truncated before the run) |
| Lag measurement | `ledger_seq` of the newest ingested row vs. the newest emitted event, sampled every 1s |

## Targets

| Metric | Target |
|---|---|
| Sustained ingestion throughput | ≥ 500 events/s (no dropped events) |
| Ingestion lag p95 | < 2 s |
| Ingestion lag p99 | < 5 s |
| Error rate | < 1 % |

## Baseline file

The measured baseline is recorded in
[`tests/load/baselines/ingestion.json`](../tests/load/baselines/ingestion.json).
The file stores the throughput and lag percentiles from the reference run and
is committed so that subsequent runs can be compared against it.

## Regression threshold

A run fails (and the regression is reported in the k6 summary and CI output) if
any of the following hold relative to the recorded baseline:

| Metric | Regression threshold |
|---|---|
| Throughput | drops more than 10 % below baseline |
| Ingestion lag p95 | increases more than 25 % above baseline |
| Ingestion lag p99 | increases more than 25 % above baseline |
| Error rate | exceeds 1 % |

When a run fails, the summary prints the baseline value, the observed value,
and the percentage delta for each breached metric.

## Baseline results

Record each ingestion run here so regressions are visible over time. Fill in
from the k6 end-of-test summary and the lag samples written by the script.

| Date | Commit | Hardware | Event rate | Throughput (events/s) | Lag p50 | Lag p95 | Lag p99 | Error rate | Pass |
|---|---|---|---|---|---|---|---|---|---|
| _pending first run_ | | | 500 events/s | | | | | | |

## Notes

- Ingestion lag is the difference between the newest event's `ledger_seq`
  timestamp and the time it becomes queryable via `GET /events`. If lag p99
  exceeds the target, check for batching/commit stalls in the ingestion writer
  and for lock contention on `contract_events`.
- Throughput below target usually indicates the ingestion writer is
  back-pressured by the DB pool; compare against the API baseline above, since
  both share the same 5-connection pool.
- Update `tests/load/baselines/ingestion.json` only when an intentional
  performance change is made, and note the reason in the commit message.
