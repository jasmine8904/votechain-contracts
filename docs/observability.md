# Observability

This is the canonical logging and observability guide for VoteChain. It covers
structured log formats, log rotation and retention, Prometheus metrics and
alert rules, health probes, and how to correlate a single request id across
services.

> Previously this content was split between `docs/observability.md` and
> `docs/logging.md`. `docs/logging.md` is now a stub that links here.

## Structured logging

The backend emits one JSON object per line (newline-delimited JSON) to stdout.
The shape is defined by the request-tracing middleware in
[`backend/src/middleware/requestTracing.ts`](../backend/src/middleware/requestTracing.ts):

| Field | Type | Description |
|---|---|---|
| `timestamp` | string (ISO 8601) | Time the log record was created, e.g. `2024-05-01T12:34:56.789Z` |
| `level` | string | One of `debug`, `info`, `warn`, `error` |
| `message` | string | Human-readable message |
| `request_id` | string | Correlation id for the request (see [Request id propagation](#request-id-propagation)) |
| `error.stack` | string | Stack trace, present only on `error` records that carry an `Error` |

Example record:

```json
{
  "timestamp": "2024-05-01T12:34:56.789Z",
  "level": "error",
  "message": "Failed to fetch proposal",
  "request_id": "3f2b1c9e-8a4d-4f6b-9c2e-1d7a5b3c9e01",
  "error": {
    "stack": "Error: connect ECONNREFUSED 127.0.0.1:6379\n    at TCPConnectWrap.afterConnect ..."
  }
}
```

`LOG_LEVEL` controls the minimum level that is emitted (`debug`/`info`/`warn`/`error`,
default `info`).

### Sensitive-field redaction

The backend **must not** ship raw log lines that contain:

- API keys or bearer tokens (request headers `Authorization`, `X-Api-Key`)
- Admin secrets or private key material
- Full wallet addresses in error traces where not necessary

The existing `backend/src/middleware/` stack already omits these from
structured log output. If you add a new logging call, ensure you redact by
excluding the field or replacing the value with `[REDACTED]` before writing to
`console.log` / the logger.

**Never** log the raw value of `process.env.ADMIN_SECRET`,
`process.env.API_KEY_*`, or any variable whose name contains `KEY`, `SECRET`,
or `TOKEN`.

## Log rotation and retention (#269)

### Docker Compose log rotation

All services in `docker-compose.yml` share a common `x-logging` YAML anchor
that enforces the `json-file` driver with bounded rotation:

```yaml
x-logging: &default-logging
  driver: json-file
  options:
    max-size: "50m"   # rotate when a log file reaches 50 MB
    max-file: "5"     # keep at most 5 rotated files per container (≤ 250 MB total)
```

This means the maximum on-disk footprint per container is **250 MB**
(5 × 50 MB). Older files are silently removed by the Docker daemon as new
ones are created.

Every service (`dev`, `backend`, `redis`, `stellar-node`, `prometheus`,
`grafana`) references this anchor via `logging: *default-logging`, so the
policy is applied uniformly.

### Production log shipping

For production deployments it is strongly recommended to ship logs to an
external aggregator rather than relying solely on the `json-file` driver.
The aggregator endpoint is configured via environment variables:

| Variable | Description | Example |
|---|---|---|
| `LOG_AGGREGATOR_URL` | HTTP(S) endpoint of your log aggregator | `https://logs.example.com/ingest` |
| `LOG_AGGREGATOR_TOKEN` | Bearer token / API key for authentication | *(set via secret manager)* |
| `LOG_LEVEL` | Minimum log level forwarded (`debug`/`info`/`warn`/`error`) | `info` |

Supported aggregators include **Loki** (via Grafana Alloy or Promtail),
**Datadog**, **Elastic/OpenSearch**, and any service that accepts newline-
delimited JSON over HTTP.

To enable shipping at the Docker Compose level, replace (or supplement) the
`json-file` driver with the vendor-provided log driver. Example for Loki:

```yaml
x-logging: &default-logging
  driver: loki
  options:
    loki-url: "${LOG_AGGREGATOR_URL}"
    loki-tenant-id: "votechain"
    max-size: "50m"
    max-file: "5"
```

## Request id propagation

Every inbound HTTP request is assigned a correlation id by
`backend/src/middleware/requestTracing.ts`:

1. If the request carries an `X-Request-Id` header, that value is reused.
   Otherwise a new UUID is generated.
2. The id is stored in an `AsyncLocalStorage` context so that any log call
   made while handling the request automatically includes `request_id`,
   without threading it through every function signature.
3. The id is echoed back on the response as the `X-Request-Id` header.
4. Outbound calls to other VoteChain services (for example the `indexer`)
   forward the same `X-Request-Id` header, so downstream services log the
   same `request_id`.

Because the id travels in a header, it can be correlated across the backend,
the indexer, and any reverse proxy or gateway that preserves `X-Request-Id`.

## Worked example: correlating a request id across services

Suppose a client calls `GET /api/proposals/42` and the backend needs to fetch
indexed data from the `indexer` service.

**1. Client sends the request (optionally with its own id):**

```http
GET /api/proposals/42 HTTP/1.1
Host: api.votechain.example
X-Request-Id: 3f2b1c9e-8a4d-4f6b-9c2e-1d7a5b3c9e01
```

**2. Backend middleware** reuses `3f2b1c9e-8a4d-4f6b-9c2e-1d7a5b3c9e01`, stores
it in `AsyncLocalStorage`, and echoes it on the response. The backend logs:

```json
{"timestamp":"2024-05-01T12:34:56.101Z","level":"info","message":"Incoming request","request_id":"3f2b1c9e-8a4d-4f6b-9c2e-1d7a5b3c9e01"}
{"timestamp":"2024-05-01T12:34:56.120Z","level":"info","message":"Forwarding request to indexer","request_id":"3f2b1c9e-8a4d-4f6b-9c2e-1d7a5b3c9e01"}
```

**3. Backend calls the indexer**, forwarding the header:

```http
GET /proposals/42 HTTP/1.1
Host: indexer:3002
X-Request-Id: 3f2b1c9e-8a4d-4f6b-9c2e-1d7a5b3c9e01
```

**4. Indexer logs** the same `request_id`:

```json
{"timestamp":"2024-05-01T12:34:56.125Z","level":"info","message":"Fetching proposal from Postgres","request_id":"3f2b1c9e-8a4d-4f6b-9c2e-1d7a5b3c9e01"}
```

**5. Backend finishes** and logs the outcome:

```json
{"timestamp":"2024-05-01T12:34:56.140Z","level":"info","message":"Request completed","request_id":"3f2b1c9e-8a4d-4f6b-9c2e-1d7a5b3c9e01"}
```

**6. Correlate.** In your log aggregator, filter on the id:

```
{service=~"backend|indexer"} |= "3f2b1c9e-8a4d-4f6b-9c2e-1d7a5b3c9e01"
```

or, with `jq` over local Docker logs:

```bash
docker compose logs backend indexer | grep 3f2b1c9e-8a4d-4f6b-9c2e-1d7a5b3c9e01
```

All four records share the same `request_id`, giving a complete timeline of
the request across services.

## Kubernetes health probes

`GET /live` is a liveness probe: it returns HTTP 200 while the process can
serve requests and does not depend on external services. `GET /ready` checks
PostgreSQL, Redis, and Stellar RPC and returns HTTP 503 if any component is
degraded. `GET /health` returns the same readiness status plus the per-component
results for diagnostics.

Set `HEALTH_CHECK_TIMEOUT_MS` to a positive number of milliseconds to change
the per-component timeout (default: 2000 ms). Configure `DATABASE_URL`,
`REDIS_URL`, and `STELLAR_RPC_URL` for the readiness checks.

Use `/live` for Kubernetes `livenessProbe` and `/ready` for
`readinessProbe`; do not use `/health` as the liveness probe because a
dependency outage should not cause Kubernetes to repeatedly restart a healthy
process.

```yaml
livenessProbe:
  httpGet:
    path: /live
    port: 3001
readinessProbe:
  httpGet:
    path: /ready
    port: 3001
```

## Metrics endpoint

`GET /metrics` returns metrics in Prometheus text-exposition format, mounted
before rate-limiting and auth (same rationale as `/health` and `/ready` — see
[STAGING.md](STAGING.md) and `backend/src/routes/health.ts`).

| Metric | Type | Labels | Description |
|---|---|---|---|
| `votechain_http_requests_total` | counter | `method`, `route`, `status` | Total HTTP requests |
| `votechain_http_request_duration_seconds` | histogram | `method`, `route`, `status` | Request latency; use `histogram_quantile()` for p50/p95/p99 |
| `votechain_cache_hit_rate` | gauge | — | Redis proposal-cache hit rate (0–1), backed by the existing `GET /metrics/cache` counters |
| `votechain_active_db_connections` | gauge | — | 1 when Redis (the backend's only persistent-connection dependency today) is connected, 0 otherwise |

Route labels use the matched Express route pattern (e.g. `/api/proposals/:id`),
not the raw URL, to keep cardinality bounded.

Default Node.js process metrics (`process_cpu_seconds_total`, memory,
event-loop lag, etc.) are also collected via `prom-client`'s
`collectDefaultMetrics()`.

## Local stack

```bash
docker compose up backend redis prometheus grafana
```

- Prometheus: http://localhost:9090 (scrapes `backend:3001/metrics` every 15s,
  config in [`infra/prometheus/prometheus.yml`](../infra/prometheus/prometheus.yml))
- Grafana: http://localhost:3002 (admin/admin, anonymous viewer access enabled
  for local dev) — the "VoteChain Backend" dashboard is auto-provisioned from
  [`infra/grafana/votechain-backend.json`](../infra/grafana/votechain-backend.json)
  via [`infra/grafana/provisioning`](../infra/grafana/provisioning)

The dashboard includes: request rate by route/status, p50/p95/p99 latency,
cache hit rate, active DB (Redis) connections, and 5xx error ratio.

### SLO dashboard (#272)

A dedicated SLO dashboard is available at
[`infra/grafana/votechain-api-slo.json`](../infra/grafana/votechain-api-slo.json),
auto-provisioned alongside the backend dashboard. It tracks two SLOs:

| SLO | Target | Measurement |
|-----|--------|-------------|
| Availability | 99.9% (error budget = 0.1%) | 5xx error rate vs total requests |
| Latency | P95 < 500ms | 95th percentile request duration |

Panels:

- **Availability %** — current and historical availability with SLO threshold
- **Error Budget Remaining** — gauge showing how much of the 30-day error
  budget remains
- **Error Budget Burn Rate** — multi-window burn rate (5m, 1h, 6h) with 2x
  and 5x threshold lines
- **P95 Latency vs SLO** — P95 latency with the 500ms SLO line
- **Error Rate** — 5xx error rate with the 0.1% error budget line
- **Request Rate by Status Class** — stacked request rate by HTTP status
- **Latency Percentiles** — p50/p95/p99 with the 500ms SLO line

## Alerting

Alert rules live in
[`infra/prometheus/alerts.yml`](../infra/prometheus/alerts.yml) and are loaded
by Prometheus via `rule_files`:

- **HighApiLatencyP99** — fires when p99 request latency exceeds 2s for 5
  minutes.
- **LowCacheHitRate** — fires when the Redis cache hit rate drops below 50%
  for 10 minutes.
- **SLOErrorBudgetBurnRate2x** — fires when the 5xx error rate exceeds 2x
  the error budget allowance over both 1h and 5m windows (warning).
- **SLOErrorBudgetBurnRate5x** — fires when the 5xx error rate exceeds 5x
  the error budget allowance over both 6h and 30m windows (critical).
- **SLOLatencyP95Exceeded** — fires when P95 latency exceeds 500ms for 10
  minutes.
- **IndexerLagHigh** — fires when the indexer lags more than 50 ledgers
  behind the Stellar ledger tip for 5 minutes (warning). The alert
  annotation links to the [Indexer lag runbook](#indexer-lag-runbook).

These rules define alert *conditions* only; wiring Alertmanager to a paging
or chat channel is left to the deploying environment and is not included
here.

### Indexer lag alert (#586)

If the indexer falls behind the ledger, proposals served by the API are
stale. The `IndexerLagHigh` rule in
[`infra/prometheus/alerts.yml`](../infra/prometheus/alerts.yml) evaluates the
`votechain_indexer_lag_ledgers` gauge, which reports the difference between
the latest ledger known to the indexer and the current Stellar ledger tip:

```yaml
- alert: IndexerLagHigh
  expr: votechain_indexer_lag_ledgers > 50
  for: 5m
  labels:
    severity: warning
  annotations:
    summary: "Indexer is lagging behind the ledger"
    description: "Indexer lag is {{ $value }} ledgers (threshold 50) for more than 5 minutes."
    runbook_url: "docs/observability.md#indexer-lag-runbook"
```

- **Threshold:** more than 50 ledgers behind the tip.
- **Sustained window:** 5 minutes (`for: 5m`) — short spikes during normal
  catch-up do not page.
- **Metric:** `votechain_indexer_lag_ledgers` (gauge, no labels).

#### Indexer lag runbook

1. **Confirm the alert is real.** Check the gauge directly in Prometheus:
   `votechain_indexer_lag_ledgers`, or query the indexer's `/metrics`
   endpoint. A steadily growing value indicates the indexer is not keeping
   up; a value that oscillates around the threshold is usually transient.
2. **Check indexer health.** Inspect the indexer container logs
   (`docker compose logs indexer` locally, or the pod logs in Kubernetes)
   for crashes, restart loops, or repeated RPC/DB errors.
3. **Check dependencies.** Verify PostgreSQL is reachable and not saturated
   (connection pool exhaustion, long-running locks) and that the Stellar RPC
   endpoint is responding within its timeout. A degraded RPC endpoint is the
   most common cause of lag.
4. **Check for a ledger backlog.** If the indexer was down and is catching
   up, confirm the lag is decreasing over time. If it is flat or growing,
   the indexer's ingestion loop is stalled.
5. **Remediate.** Restart the indexer if it is wedged
   (`docker compose restart indexer` locally, or delete the pod in
   Kubernetes). If lag persists, scale the indexer or reduce its batch size
   so each ledger is processed faster, and escalate to the indexer owner.
6. **Verify recovery.** Confirm `votechain_indexer_lag_ledgers` drops below
   the threshold and the alert resolves in Prometheus.

#### Triggering the alert with a test metric

To validate the alert end-to-end without waiting for real lag, push a test
value to the Prometheus Pushgateway (or temporarily set the gauge in a dev
environment) above the threshold and keep it there for the 5-minute window:

```bash
cat <<'EOF' | curl --data-binary @- http://localhost:9091/metrics/job/indexer-lag-test
# TYPE votechain_indexer_lag_ledgers gauge
votechain_indexer_lag_ledgers 100
EOF
```

Within 5 minutes `IndexerLagHigh` should transition to firing in the
Prometheus UI (http://localhost:9090/alerts). Remove the test metric
afterwards to let the alert resolve:

```bash
curl -X DELETE http://localhost:9091/metrics/job/indexer-lag-test
```

## Known gaps

- `votechain_active_db_connections` reflects Redis connectivity (the only
  persistent-connection dependency the Node backend currently has), not a
  SQL connection pool. The `indexer` service maintains a Postgres pool
  (`sqlx::PgPool`) but does not yet expose Prometheus metrics — a natural
  follow-up if/when the indexer's HTTP surface needs its own dashboard.
- Grafana runs with anonymous viewer access and a default `admin/admin`
  password for local-dev convenience only; do not reuse this
  `docker-compose.yml` configuration as-is in a shared or public environment.