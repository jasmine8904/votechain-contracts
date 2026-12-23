// k6 load test for the indexer API (issue #89).
//
// Scenario 1 (spike): 1000 concurrent virtual users hammering GET /events.
// Scenario 2 (steady): constant 500 req/s for 1 minute — the SLO scenario.
//
// Threshold: p99 latency < 500ms at 500 req/s (indexer configured with
// 5 DB connections, see docs/load-test-baseline.md).
//
// Usage: k6 run -e BASE_URL=http://localhost:4000 tests/load/events.js
//
// Machine-readable summary (issue #529):
//   k6 run -e BASE_URL=... tests/load/events.js
// writes a JSON summary to tests/load/results/summary.json (or the path in
// SUMMARY_OUT) containing http_reqs rate, http_req_duration percentiles and
// http_req_failed rate, which the CI regression gate compares against the
// stored baseline in docs/load-test-baseline.md.
import http from 'k6/http';
import { check } from 'k6';
import { textSummary } from 'https://jslib.k6.io/k6-summary/0.1.0/index.js';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:4000';
const SUMMARY_OUT = __ENV.SUMMARY_OUT || 'tests/load/results/summary.json';

export const options = {
  scenarios: {
    concurrent_1000: {
      executor: 'per-vu-iterations',
      vus: 1000,
      iterations: 1,
      maxDuration: '30s',
      tags: { scenario: 'concurrent_1000' },
    },
    steady_500rps: {
      executor: 'constant-arrival-rate',
      rate: 500,
      timeUnit: '1s',
      duration: '1m',
      preAllocatedVUs: 200,
      maxVUs: 1000,
      startTime: '35s',
      tags: { scenario: 'steady_500rps' },
    },
  },
  thresholds: {
    'http_req_duration{scenario:steady_500rps}': ['p(99)<500'],
    'http_req_failed': ['rate<0.01'],
    'checks': ['rate>0.99'],
  },
};

export default function () {
  const res = http.get(`${BASE_URL}/events`);
  check(res, {
    'status is 200': (r) => r.status === 200,
    'body is a JSON array': (r) => Array.isArray(r.json()),
  });
}

// Build a compact, stable JSON document for the CI regression gate.
// The shape is intentionally flat and explicit so the comparison script does
// not have to understand k6's full metric tree.
function buildThroughputSummary(data) {
  const metrics = data.metrics || {};

  const reqs = metrics.http_reqs || {};
  const duration = metrics.http_req_duration || {};
  const failed = metrics.http_req_failed || {};
  const checks = metrics.checks || {};

  const durationValues = duration.values || {};
  const steadyDuration =
    (metrics['http_req_duration{scenario:steady_500rps}'] || {}).values || {};

  return {
    generated_at: new Date().toISOString(),
    base_url: BASE_URL,
    // Throughput: requests per second across the whole run.
    http_reqs_rate: reqs.values ? reqs.values.rate : null,
    http_reqs_count: reqs.values ? reqs.values.count : null,
    // Latency percentiles (ms) for all requests.
    http_req_duration: {
      avg: durationValues.avg ?? null,
      min: durationValues.min ?? null,
      med: durationValues.med ?? null,
      p90: durationValues['p(90)'] ?? null,
      p95: durationValues['p(95)'] ?? null,
      p99: durationValues['p(99)'] ?? null,
      max: durationValues.max ?? null,
    },
    // Latency percentiles (ms) for the steady 500 rps SLO scenario.
    steady_500rps_duration: {
      avg: steadyDuration.avg ?? null,
      p95: steadyDuration['p(95)'] ?? null,
      p99: steadyDuration['p(99)'] ?? null,
      max: steadyDuration.max ?? null,
    },
    // Error rate (fraction of failed requests).
    http_req_failed_rate: failed.values ? failed.values.rate : null,
    // Check pass rate.
    checks_rate: checks.values ? checks.values.rate : null,
    // Threshold outcomes, useful for debugging gate failures.
    thresholds: data.root_group
      ? undefined
      : undefined,
  };
}

export function handleSummary(data) {
  const summary = buildThroughputSummary(data);
  const out = {};
  out[SUMMARY_OUT] = JSON.stringify(summary, null, 2);
  // Keep the human-readable k6 output on stdout for CI logs.
  out.stdout = textSummary(data, { indent: ' ', enableColors: true });
  return out;
}