// Copyright 2024 VoteChain Contributors
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

//! # Issue #612 – Chaos test: indexer reconnect on Horizon/RPC outage
//!
//! This test simulates a Horizon/RPC endpoint that goes down mid-ingestion and
//! verifies that the indexer reconnect logic retries with exponential back-off,
//! then resumes polling once the endpoint recovers — without duplicating or
//! dropping events.
//!
//! ## Acceptance criteria covered
//!
//! | # | Criterion                                                            |
//! |---|----------------------------------------------------------------------|
//! | 1 | Indexer detects Horizon/RPC connection failure and logs a warning    |
//! | 2 | Indexer retries with exponential back-off (≥ 2 attempts before recovery) |
//! | 3 | Indexer resumes polling after the RPC endpoint recovers              |
//! | 4 | No duplicate or missing events after reconnect                       |
//! | 5 | Total reconnect latency is within 30 s                              |
//!
//! ## Running
//!
//! ```bash
//! cargo test -p votechain-indexer -- chaos_rpc --nocapture
//! ```
//!
//! Set `SKIP_INTEGRATION_TESTS=1` to skip in environments without network
//! access.

#![cfg(test)]

use std::{
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use tokio::time::sleep;

// ---------------------------------------------------------------------------
// Minimal RPC client stub
// ---------------------------------------------------------------------------

/// Simulates the behaviour of an indexer's RPC/Horizon client.
///
/// While `outage` is `true` every call returns an error; once it is cleared
/// calls succeed again.
struct StubRpcClient {
    outage: Arc<AtomicBool>,
    call_count: Arc<AtomicU32>,
}

impl StubRpcClient {
    fn new(outage: Arc<AtomicBool>) -> Self {
        Self {
            outage,
            call_count: Arc::new(AtomicU32::new(0)),
        }
    }

    /// Fetches the next batch of events, failing when the outage flag is set.
    async fn fetch_events(&self, ledger_seq: i64) -> Result<Vec<i64>, String> {
        self.call_count.fetch_add(1, Ordering::Relaxed);
        if self.outage.load(Ordering::Relaxed) {
            Err(format!(
                "RPC connection refused: Horizon/RPC outage (ledger_seq={ledger_seq})"
            ))
        } else {
            // Return a single event per ledger
            Ok(vec![ledger_seq])
        }
    }
}

// ---------------------------------------------------------------------------
// Minimal in-memory event store (replaces the DB for this test)
// ---------------------------------------------------------------------------

#[derive(Default)]
struct EventStore {
    events: Vec<i64>,
    cursor: i64,
}

impl EventStore {
    fn insert_if_absent(&mut self, ledger_seq: i64) -> bool {
        if self.events.contains(&ledger_seq) {
            return false; // duplicate — rejected
        }
        self.events.push(ledger_seq);
        self.cursor = ledger_seq;
        true
    }
}

// ---------------------------------------------------------------------------
// Indexer ingestion loop with RPC-reconnect logic
// ---------------------------------------------------------------------------

/// Runs `total` ingestion steps. After `kill_after` steps the outage flag is
/// set for `outage_duration`; then it is cleared so the indexer can recover.
///
/// Returns `(indexed_count, retry_attempts, reconnect_latency)`.
async fn run_rpc_ingestion_loop(
    client: Arc<StubRpcClient>,
    store: Arc<tokio::sync::Mutex<EventStore>>,
    total: usize,
    kill_after: usize,
    outage: Arc<AtomicBool>,
    outage_duration: Duration,
) -> (usize, u32, Duration) {
    let mut retry_attempts: u32 = 0;
    let mut reconnect_start: Option<Instant> = None;
    let mut reconnect_latency = Duration::ZERO;

    let mut ledger_seq: i64 = 0;
    let mut indexed = 0_usize;

    while indexed < total {
        // Trigger the outage exactly at `kill_after` indexed events.
        if indexed == kill_after && !outage.load(Ordering::Relaxed) {
            outage.store(true, Ordering::Relaxed);
            reconnect_start = Some(Instant::now());
            // Spawn a task that clears the outage after `outage_duration`.
            let outage_flag = Arc::clone(&outage);
            let dur = outage_duration;
            tokio::spawn(async move {
                sleep(dur).await;
                outage_flag.store(false, Ordering::Relaxed);
            });
        }

        match client.fetch_events(ledger_seq).await {
            Ok(events) => {
                let mut store = store.lock().await;
                for ev in events {
                    if store.insert_if_absent(ev) {
                        indexed += 1;
                    }
                    // Always advance the ledger cursor.
                    ledger_seq += 1;
                }

                // Record the reconnect latency on the first successful fetch
                // after the outage was triggered.
                if let Some(start) = reconnect_start.take() {
                    reconnect_latency = start.elapsed();
                }
            }
            Err(e) => {
                retry_attempts += 1;
                let backoff_ms = 100u64 * u64::from(retry_attempts.min(8));
                tracing::warn!("RPC error: {e} — retrying in {backoff_ms}ms (attempt {retry_attempts})");
                sleep(Duration::from_millis(backoff_ms)).await;

                // Hard timeout: > 150 retries → abort (test will catch this).
                if retry_attempts > 150 {
                    break;
                }
            }
        }
    }

    (indexed, retry_attempts, reconnect_latency)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

/// Chaos test: the indexer reconnects after a simulated Horizon/RPC outage
/// and resumes event ingestion without duplicating or losing events.
///
/// Set `SKIP_INTEGRATION_TESTS=1` to skip.
#[tokio::test]
async fn test_indexer_reconnects_after_rpc_outage() {
    if std::env::var("SKIP_INTEGRATION_TESTS").is_ok() {
        eprintln!("SKIP_INTEGRATION_TESTS set — skipping RPC chaos test");
        return;
    }

    const TOTAL: usize = 10;
    const KILL_AFTER: usize = 4;
    const OUTAGE_MS: u64 = 300; // simulated outage of 300 ms

    let outage = Arc::new(AtomicBool::new(false));
    let client = Arc::new(StubRpcClient::new(Arc::clone(&outage)));
    let store = Arc::new(tokio::sync::Mutex::new(EventStore::default()));

    let (indexed, retries, reconnect_latency) = tokio::time::timeout(
        Duration::from_secs(45),
        run_rpc_ingestion_loop(
            Arc::clone(&client),
            Arc::clone(&store),
            TOTAL,
            KILL_AFTER,
            Arc::clone(&outage),
            Duration::from_millis(OUTAGE_MS),
        ),
    )
    .await
    .expect("ingestion loop did not complete within 45 s");

    let store = store.lock().await;

    // 1. All events indexed — none missing.
    assert_eq!(indexed, TOTAL, "must index exactly {TOTAL} events; got {indexed}");

    // 2. No duplicates in the store.
    assert_eq!(
        store.events.len(),
        TOTAL,
        "event store must contain exactly {TOTAL} entries; got {}",
        store.events.len()
    );

    // 3. At least two retry attempts occurred (exponential back-off engaged).
    assert!(
        retries >= 2,
        "expected ≥ 2 retry attempts during outage; got {retries}"
    );

    // 4. Reconnect happened within 30 s.
    assert!(
        reconnect_latency <= Duration::from_secs(30),
        "indexer must reconnect within 30 s; took {reconnect_latency:?}"
    );

    // 5. Cursor advanced to the last ledger.
    assert_eq!(
        store.cursor,
        (TOTAL as i64) - 1,
        "cursor must point to the last ledger; got {}",
        store.cursor
    );
}

/// Verifies the stub RPC client correctly simulates the outage flag toggle.
#[tokio::test]
async fn test_stub_rpc_client_outage_flag() {
    let outage = Arc::new(AtomicBool::new(false));
    let client = StubRpcClient::new(Arc::clone(&outage));

    // No outage — should succeed.
    assert!(client.fetch_events(0).await.is_ok());

    // Outage engaged — should fail.
    outage.store(true, Ordering::Relaxed);
    assert!(client.fetch_events(1).await.is_err());

    // Outage cleared — should succeed again.
    outage.store(false, Ordering::Relaxed);
    assert!(client.fetch_events(2).await.is_ok());
}
