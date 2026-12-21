import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { SharedArray } from 'k6/data';
import exec from 'k6/execution';

// ---------------------------------------------------------------------------
// Configuration (all overridable via environment variables)
// ---------------------------------------------------------------------------

const BASE_URL = __ENV.INDEXER_URL || 'http://localhost:3000';
const INGEST_PATH = __ENV.INGEST_PATH || '/events';
const STATS_PATH = __ENV.STATS_PATH || '/stats';

// Target event rate (events per second) driven through the ingestion path.
const TARGET_EVENTS_PER_SEC = Number(__ENV.EVENTS_PER_SEC || 500);
// Duration of the steady-state load phase.
const STEADY_DURATION = __ENV.STEADY_DURATION || '2m';
// Ramp-up duration before steady state.
const RAMP_DURATION = __ENV.RAMP_DURATION || '30s';
// Ramp-down duration after steady state.
const RAMP_DOWN_DURATION = __ENV.RAMP_DOWN_DURATION || '30s';

// SLO thresholds.
const SLO_MIN_THROUGHPUT = Number(__ENV.SLO_MIN_THROUGHPUT || TARGET_EVENTS_PER_SEC * 0.9);
const SLO_MAX_LAG_SECONDS = Number(__ENV.SLO_MAX_LAG_SECONDS || 10);
const SLO_MAX_ERROR_RATE = Number(__ENV.SLO_MAX_ERROR_RATE || 0.01);

// Regression thresholds compared against the stored baseline.
const REGRESSION_THROUGHPUT_DROP_PCT = Number(__ENV.REGRESSION_THROUGHPUT_DROP_PCT || 15);
const REGRESSION_LAG_INCREASE_PCT = Number(__ENV.REGRESSION_LAG_INCREASE_PCT || 25);

// How often (in iterations) to poll the indexer stats endpoint for lag.
const STATS_POLL_EVERY = Number(__ENV.STATS_POLL_EVERY || 20);

// ---------------------------------------------------------------------------
// Baseline
// ---------------------------------------------------------------------------

const baseline = new SharedArray('indexer-baseline', function () {
  try {
    const raw = open('../indexer-baseline.json');
    return [JSON.parse(raw)];
  } catch (e) {
    // No baseline available yet; the test will still run and assert SLOs.
    return [{ throughput_eps: null, lag_seconds: null }];
  }
})[0];

// ---------------------------------------------------------------------------
// Custom metrics
// ---------------------------------------------------------------------------

const eventsIngested = new Counter('indexer_events_ingested');
const eventsFailed = new Counter('indexer_events_failed');
const ingestErrorRate = new Rate('indexer_ingest_error_rate');
const ingestLatency = new Trend('indexer_ingest_latency_ms', true);
const ingestionLag = new Trend('indexer_ingestion_lag_seconds', true);
const throughput = new Trend('indexer_throughput_eps', true);

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export const options = {
  scenarios: {
    indexer_ingestion: {
      executor: 'ramping-arrival-rate',
      startRate: Math.max(1, Math.floor(TARGET_EVENTS_PER_SEC / 10)),
      timeUnit: '1s',
      preAllocatedVUs: Number(__ENV.PRE_ALLOCATED_VUS || 50),
      maxVUs: Number(__ENV.MAX_VUS || 200),
      stages: [
        { target: TARGET_EVENTS_PER_SEC, duration: RAMP_DURATION },
        { target: TARGET_EVENTS_PER_SEC, duration: STEADY_DURATION },
        { target: 0, duration: RAMP_DOWN_DURATION },
      ],
    },
  },
  thresholds: {
    // Throughput SLO: at least SLO_MIN_THROUGHPUT events/sec on average.
    indexer_throughput_eps: [`avg>=${SLO_MIN_THROUGHPUT}`],
    // Lag SLO: average ingestion lag must stay under the configured maximum.
    indexer_ingestion_lag_seconds: [`avg<=${SLO_MAX_LAG_SECONDS}`],
    // Error SLO.
    indexer_ingest_error_rate: [`rate<=${SLO_MAX_ERROR_RATE}`],
    // HTTP-level sanity checks.
    http_req_failed: [`rate<=${SLO_MAX_ERROR_RATE}`],
  },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildEvent(seq) {
  const now = Date.now();
  return {
    id: `load-${exec.vu.idInTest}-${seq}-${now}`,
    type: 'load_test_event',
    timestamp: new Date(now).toISOString(),
    payload: {
      sequence: seq,
      source: 'k6-indexer-ingestion',
      value: Math.random(),
    },
  };
}

function fetchStats() {
  const res = http.get(`${BASE_URL}${STATS_PATH}`, { tags: { name: 'indexer_stats' } });
  if (res.status !== 200) {
    return null;
  }
  try {
    return res.json();
  } catch (e) {
    return null;
  }
}

function extractLagSeconds(stats) {
  if (!stats) return null;
  // Support a few common shapes returned by indexer /stats endpoints.
  if (typeof stats.lag_seconds === 'number') return stats.lag_seconds;
  if (typeof stats.ingestion_lag_seconds === 'number') return stats.ingestion_lag_seconds;
  if (stats.lag && typeof stats.lag.seconds === 'number') return stats.lag.seconds;
  if (typeof stats.last_processed_timestamp === 'number') {
    return Math.max(0, (Date.now() - stats.last_processed_timestamp) / 1000);
  }
  if (typeof stats.last_processed_timestamp === 'string') {
    const ts = Date.parse(stats.last_processed_timestamp);
    if (!Number.isNaN(ts)) {
      return Math.max(0, (Date.now() - ts) / 1000);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Default function: drive events through the ingestion path
// ---------------------------------------------------------------------------

export default function () {
  const seq = exec.scenario.iterationInTest;
  const event = buildEvent(seq);

  const res = http.post(`${BASE_URL}${INGEST_PATH}`, JSON.stringify(event), {
    headers: { 'Content-Type': 'application/json' },
    tags: { name: 'indexer_ingest' },
  });

  const ok = check(res, {
    'ingest status is 2xx': (r) => r.status >= 200 && r.status < 300,
  });

  ingestLatency.add(res.timings.duration);

  if (ok) {
    eventsIngested.add(1);
    ingestErrorRate.add(false);
  } else {
    eventsFailed.add(1);
    ingestErrorRate.add(true);
  }

  // Periodically poll the indexer stats endpoint to measure ingestion lag.
  if (seq % STATS_POLL_EVERY === 0) {
    const stats = fetchStats();
    const lag = extractLagSeconds(stats);
    if (lag !== null) {
      ingestionLag.add(lag);
    }
  }
}

// ---------------------------------------------------------------------------
// Summary: record throughput, lag, and compare against baseline
// ---------------------------------------------------------------------------

export function handleSummary(data) {
  const metrics = data.metrics || {};

  const avgThroughput =
    metrics.indexer_throughput_eps && metrics.indexer_throughput_eps.values
      ? metrics.indexer_throughput_eps.values.avg
      : null;
  const avgLag =
    metrics.indexer_ingestion_lag_seconds && metrics.indexer_ingestion_lag_seconds.values
      ? metrics.indexer_ingestion_lag_seconds.values.avg
      : null;
  const errorRate =
    metrics.indexer_ingest_error_rate && metrics.indexer_ingest_error_rate.values
      ? metrics.indexer_ingest_error_rate.values.rate
      : null;

  // Derive throughput from ingested counter over the test duration if the
  // trend metric was not populated (e.g. no samples recorded).
  const ingestedCount =
    metrics.indexer_events_ingested && metrics.indexer_events_ingested.values
      ? metrics.indexer_events_ingested.values.count
      : 0;
  const durationSeconds =
    metrics.iteration_duration && metrics.iteration_duration.values
      ? metrics.iteration_duration.values.avg
      : 0;

  const measuredThroughput =
    avgThroughput !== null
      ? avgThroughput
      : durationSeconds > 0
      ? ingestedCount / durationSeconds
      : ingestedCount;

  const regressions = [];

  if (baseline.throughput_eps !== null && baseline.throughput_eps !== undefined) {
    const minAllowed = baseline.throughput_eps * (1 - REGRESSION_THROUGHPUT_DROP_PCT / 100);
    if (measuredThroughput < minAllowed) {
      regressions.push(
        `Throughput regression: ${measuredThroughput.toFixed(2)} eps < baseline ${baseline.throughput_eps} eps ` +
          `(allowed drop ${REGRESSION_THROUGHPUT_DROP_PCT}%, min ${minAllowed.toFixed(2)} eps)`
      );
    }
  }

  if (baseline.lag_seconds !== null && baseline.lag_seconds !== undefined && avgLag !== null) {
    const maxAllowed = baseline.lag_seconds * (1 + REGRESSION_LAG_INCREASE_PCT / 100);
    if (avgLag > maxAllowed) {
      regressions.push(
        `Lag regression: ${avgLag.toFixed(2)}s > baseline ${baseline.lag_seconds}s ` +
          `(allowed increase ${REGRESSION_LAG_INCREASE_PCT}%, max ${maxAllowed.toFixed(2)}s)`
      );
    }
  }

  const sloViolations = [];
  if (measuredThroughput < SLO_MIN_THROUGHPUT) {
    sloViolations.push(
      `Throughput SLO violated: ${measuredThroughput.toFixed(2)} eps < ${SLO_MIN_THROUGHPUT} eps`
    );
  }
  if (avgLag !== null && avgLag > SLO_MAX_LAG_SECONDS) {
    sloViolations.push(`Lag SLO violated: ${avgLag.toFixed(2)}s > ${SLO_MAX_LAG_SECONDS}s`);
  }
  if (errorRate !== null && errorRate > SLO_MAX_ERROR_RATE) {
    sloViolations.push(`Error rate SLO violated: ${errorRate} > ${SLO_MAX_ERROR_RATE}`);
  }

  const summary = {
    timestamp: new Date().toISOString(),
    target_events_per_sec: TARGET_EVENTS_PER_SEC,
    measured: {
      throughput_eps: Number(measuredThroughput.toFixed(2)),
      lag_seconds: avgLag !== null ? Number(avgLag.toFixed(3)) : null,
      error_rate: errorRate !== null ? Number(errorRate.toFixed(4)) : null,
      events_ingested: ingestedCount,
    },
    slo: {
      min_throughput_eps: SLO_MIN_THROUGHPUT,
      max_lag_seconds: SLO_MAX_LAG_SECONDS,
      max_error_rate: SLO_MAX_ERROR_RATE,
    },
    baseline: {
      throughput_eps: baseline.throughput_eps,
      lag_seconds: baseline.lag_seconds,
    },
    regression_thresholds: {
      throughput_drop_pct: REGRESSION_THROUGHPUT_DROP_PCT,
      lag_increase_pct: REGRESSION_LAG_INCREASE_PCT,
    },
    slo_violations: sloViolations,
    regressions: regressions,
    passed: sloViolations.length === 0 && regressions.length === 0,
  };

  const lines = [];
  lines.push('=== Indexer Ingestion Load Test Summary ===');
  lines.push(`Target rate:        ${TARGET_EVENTS_PER_SEC} events/sec`);
  lines.push(`Measured throughput: ${summary.measured.throughput_eps} events/sec`);
  lines.push(`Measured lag:        ${summary.measured.lag_seconds ?? 'n/a'} s`);
  lines.push(`Error rate:          ${summary.measured.error_rate ?? 'n/a'}`);
  lines.push(`Events ingested:     ${summary.measured.events_ingested}`);
  lines.push('');
  lines.push('SLO thresholds:');
  lines.push(`  min throughput: ${SLO_MIN_THROUGHPUT} eps`);
  lines.push(`  max lag:        ${SLO_MAX_LAG_SECONDS} s`);
  lines.push(`  max error rate: ${SLO_MAX_ERROR_RATE}`);
  lines.push('');
  if (sloViolations.length > 0) {
    lines.push('SLO VIOLATIONS:');
    sloViolations.forEach((v) => lines.push(`  - ${v}`));
  } else {
    lines.push('SLO: PASS');
  }
  lines.push('');
  if (regressions.length > 0) {
    lines.push('REGRESSIONS DETECTED:');
    regressions.forEach((r) => lines.push(`  - ${r}`));
  } else {
    lines.push('Baseline comparison: PASS (no regression beyond threshold)');
  }
  lines.push('');
  lines.push(`Overall: ${summary.passed ? 'PASS' : 'FAIL'}`);

  const summaryText = lines.join('\n');

  // Fail the run (non-zero exit) when SLOs or regression thresholds are breached.
  if (!summary.passed) {
    throw new Error(
      `Indexer ingestion load test failed:\n${sloViolations.concat(regressions).join('\n')}`
    );
  }

  return {
    stdout: `${summaryText}\n`,
    'tests/load/indexer-ingestion-summary.json': JSON.stringify(summary, null, 2),
  };
}