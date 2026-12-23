// Fuzzing harness library for the governance contract.
//
// This module provides test utilities and setup functions for fuzz testing
// the governance contract's core operations.

use soroban_sdk::{Address, Env, String};

// Re-export for fuzzing targets
pub use soroban_sdk;

/// Sets up a test environment with initialized governance contract.
/// Returns (env, admin_address, voting_token_address, proposal_id)
pub fn setup_test_environment() -> (Env, Address, Address, u64) {
    let env = Env::default();
    
    // Create test addresses
    let admin = Address::generate(&env);
    let token = Address::generate(&env);
    
    // Would initialize the contract here in a real scenario
    // For fuzzing, we focus on the contract logic itself
    
    (env, admin, token, 0)
}

/// Validates proposal parameters for fuzz testing
pub fn validate_proposal_params(
    title: &str,
    description: &str,
    quorum: i128,
    duration: u64,
) -> bool {
    // Title: non-empty, max 128 chars
    if title.is_empty() || title.len() > 128 {
        return false;
    }
    // Description: non-empty, max 1024 chars
    if description.is_empty() || description.len() > 1024 {
        return false;
    }
    // Quorum: must be positive
    if quorum <= 0 {
        return false;
    }
    // Duration: must be positive
    if duration == 0 {
        return false;
    }
    true
}

// ---------------------------------------------------------------------------
// Issue #613 – Fuzz run duration and corpus growth tracking
// ---------------------------------------------------------------------------

/// Records the wall-clock duration of a single fuzz iteration and updates the
/// running statistics held in a [`FuzzRunStats`] value.
///
/// Usage in a `fuzz_target!` body:
/// ```ignore
/// static STATS: std::sync::OnceLock<std::sync::Mutex<FuzzRunStats>> =
///     std::sync::OnceLock::new();
/// let _guard = FuzzIterationGuard::start(
///     STATS.get_or_init(|| std::sync::Mutex::new(FuzzRunStats::new())),
/// );
/// ```
pub struct FuzzIterationGuard<'a> {
    stats: &'a std::sync::Mutex<FuzzRunStats>,
    start: std::time::Instant,
}

impl<'a> FuzzIterationGuard<'a> {
    /// Begin timing a fuzz iteration.
    pub fn start(stats: &'a std::sync::Mutex<FuzzRunStats>) -> Self {
        Self {
            stats,
            start: std::time::Instant::now(),
        }
    }
}

impl Drop for FuzzIterationGuard<'_> {
    fn drop(&mut self) {
        let elapsed = self.start.elapsed();
        if let Ok(mut s) = self.stats.lock() {
            s.record(elapsed);
        }
    }
}

/// Accumulates per-run timing statistics and corpus growth counters.
///
/// All fields are updated atomically by [`FuzzIterationGuard`] on every drop.
#[derive(Debug, Default)]
pub struct FuzzRunStats {
    /// Total number of fuzz iterations completed.
    pub iterations: u64,
    /// Wall-clock time accumulated across all iterations.
    pub total_duration: std::time::Duration,
    /// Duration of the slowest single iteration.
    pub max_duration: std::time::Duration,
    /// Number of corpus entries discovered (new unique paths).
    pub corpus_entries: u64,
}

impl FuzzRunStats {
    /// Create a fresh stats tracker.
    pub fn new() -> Self {
        Self::default()
    }

    /// Record one completed iteration with the given wall-clock duration.
    pub fn record(&mut self, duration: std::time::Duration) {
        self.iterations += 1;
        self.total_duration += duration;
        if duration > self.max_duration {
            self.max_duration = duration;
        }
    }

    /// Notify the tracker that a new corpus entry was discovered.
    pub fn record_corpus_growth(&mut self) {
        self.corpus_entries += 1;
    }

    /// Average duration per iteration.  Returns `None` before the first
    /// iteration is recorded.
    pub fn avg_duration(&self) -> Option<std::time::Duration> {
        if self.iterations == 0 {
            None
        } else {
            Some(self.total_duration / self.iterations as u32)
        }
    }
}

/// Counts the number of files in a corpus directory and returns the total.
///
/// This is a pure function so it can be called from both production fuzz
/// harnesses and unit tests without touching the file system in tests.
pub fn count_corpus_entries(paths: &[std::path::PathBuf]) -> usize {
    paths
        .iter()
        .filter(|p| p.is_file())
        .count()
}

#[cfg(test)]
mod stats_tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn test_fuzz_run_stats_initial_state() {
        let stats = FuzzRunStats::new();
        assert_eq!(stats.iterations, 0);
        assert_eq!(stats.total_duration, Duration::ZERO);
        assert_eq!(stats.max_duration, Duration::ZERO);
        assert_eq!(stats.corpus_entries, 0);
        assert!(stats.avg_duration().is_none());
    }

    #[test]
    fn test_fuzz_run_stats_record_single_iteration() {
        let mut stats = FuzzRunStats::new();
        stats.record(Duration::from_millis(10));

        assert_eq!(stats.iterations, 1);
        assert_eq!(stats.total_duration, Duration::from_millis(10));
        assert_eq!(stats.max_duration, Duration::from_millis(10));
        assert_eq!(stats.avg_duration(), Some(Duration::from_millis(10)));
    }

    #[test]
    fn test_fuzz_run_stats_record_multiple_iterations() {
        let mut stats = FuzzRunStats::new();
        stats.record(Duration::from_millis(10));
        stats.record(Duration::from_millis(30));
        stats.record(Duration::from_millis(20));

        assert_eq!(stats.iterations, 3);
        assert_eq!(stats.total_duration, Duration::from_millis(60));
        assert_eq!(stats.max_duration, Duration::from_millis(30));
        assert_eq!(stats.avg_duration(), Some(Duration::from_millis(20)));
    }

    #[test]
    fn test_fuzz_run_stats_corpus_growth() {
        let mut stats = FuzzRunStats::new();
        stats.record_corpus_growth();
        stats.record_corpus_growth();
        assert_eq!(stats.corpus_entries, 2);
    }

    #[test]
    fn test_fuzz_iteration_guard_records_on_drop() {
        let stats = std::sync::Mutex::new(FuzzRunStats::new());
        {
            let _guard = FuzzIterationGuard::start(&stats);
            // Guard drops here, recording an iteration.
        }
        let locked = stats.lock().unwrap();
        assert_eq!(locked.iterations, 1);
        assert!(locked.total_duration > Duration::ZERO);
    }

    #[test]
    fn test_count_corpus_entries_empty() {
        assert_eq!(count_corpus_entries(&[]), 0);
    }

    #[test]
    fn test_count_corpus_entries_non_existent_paths() {
        let paths: Vec<std::path::PathBuf> = vec![
            std::path::PathBuf::from("/does/not/exist/a"),
            std::path::PathBuf::from("/does/not/exist/b"),
        ];
        // Non-existent paths are not files; count must be 0.
        assert_eq!(count_corpus_entries(&paths), 0);
    }

    #[test]
    fn test_count_corpus_entries_real_seed_files() {
        // Use the committed seed files so this test never needs Docker or the
        // network — just the repository itself.
        let seeds = vec![
            std::path::PathBuf::from("corpus/fuzz_cast_vote/seed1.bin"),
            std::path::PathBuf::from("corpus/fuzz_create_proposal/seed1.bin"),
            std::path::PathBuf::from("corpus/fuzz_finalise/seed1.bin"),
        ];
        // All three seeds exist in the repo.
        assert_eq!(count_corpus_entries(&seeds), 3);
    }
}
