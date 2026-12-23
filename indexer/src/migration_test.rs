//! Migration tests for the indexer database schema.
//!
//! These tests spin up a throwaway PostgreSQL instance via testcontainers,
//! apply every SQL migration in `indexer/migrations` in filename order, and
//! verify that the proposal search index introduced by
//! `003_add_proposal_search.sql` is created and can be rolled back cleanly.
//!
//! Set `SKIP_INTEGRATION_TESTS=1` to skip these tests when Docker is not
//! available.

use std::path::{Path, PathBuf};

use sqlx::{postgres::PgPoolOptions, PgPool};
use testcontainers_modules::postgres::Postgres;
use testcontainers_modules::testcontainers::runners::AsyncRunner;
use testcontainers_modules::testcontainers::ContainerAsync;

/// Migrations applied in filename order.
const MIGRATIONS: &[&str] = &[
    "001_init.sql",
    "002_add_voter_index.sql",
    "003_add_proposal_search.sql",
    "003_dedupe_events.sql",
    "004_admin_audit_log.sql",
    "005_analytics_buckets.sql",
];

/// Rollback SQL for `003_add_proposal_search.sql`.
const ROLLBACK_003: &str = r#"
DROP INDEX IF EXISTS proposals_search_idx;
ALTER TABLE proposals DROP COLUMN IF EXISTS search_vector;
"#;

fn skip_integration_tests() -> bool {
    matches!(
        std::env::var("SKIP_INTEGRATION_TESTS").as_deref(),
        Ok("1") | Ok("true") | Ok("TRUE") | Ok("yes") | Ok("YES")
    )
}

fn migrations_dir() -> PathBuf {
    // `CARGO_MANIFEST_DIR` points at `indexer/`.
    Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations")
}

async fn start_postgres() -> (ContainerAsync<Postgres>, PgPool) {
    let container = Postgres::default()
        .start()
        .await
        .expect("failed to start postgres testcontainer");

    let host = container
        .get_host()
        .await
        .expect("failed to resolve container host");
    let port = container
        .get_host_port_ipv4(5432)
        .await
        .expect("failed to resolve container port");

    let url = format!("postgres://postgres:postgres@{host}:{port}/postgres");

    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&url)
        .await
        .expect("failed to connect to postgres testcontainer");

    (container, pool)
}

async fn apply_migrations(pool: &PgPool) {
    let dir = migrations_dir();
    for name in MIGRATIONS {
        let path = dir.join(name);
        let sql = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("failed to read migration {}: {e}", path.display()));
        sqlx::raw_sql(&sql)
            .execute(pool)
            .await
            .unwrap_or_else(|e| panic!("failed to apply migration {name}: {e}"));
    }
}

async fn index_exists(pool: &PgPool, index_name: &str) -> bool {
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1",
    )
    .bind(index_name)
    .fetch_one(pool)
    .await
    .expect("failed to query pg_indexes");
    count > 0
}

async fn column_exists(pool: &PgPool, table: &str, column: &str) -> bool {
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM information_schema.columns \
         WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2",
    )
    .bind(table)
    .bind(column)
    .fetch_one(pool)
    .await
    .expect("failed to query information_schema.columns");
    count > 0
}

#[tokio::test]
async fn migrations_forward_creates_proposal_search_index() {
    if skip_integration_tests() {
        eprintln!("SKIP_INTEGRATION_TESTS set; skipping migration test");
        return;
    }

    let (_container, pool) = start_postgres().await;
    apply_migrations(&pool).await;

    assert!(
        column_exists(&pool, "proposals", "search_vector").await,
        "expected proposals.search_vector column to exist after migrations"
    );
    assert!(
        index_exists(&pool, "proposals_search_idx").await,
        "expected proposals_search_idx index to exist after migrations"
    );

    // Confirm the index is a GIN index on the search_vector column.
    let index_def: String = sqlx::query_scalar(
        "SELECT indexdef FROM pg_indexes \
         WHERE schemaname = 'public' AND indexname = 'proposals_search_idx'",
    )
    .fetch_one(&pool)
    .await
    .expect("failed to fetch index definition");

    let lower = index_def.to_lowercase();
    assert!(
        lower.contains("using gin"),
        "expected proposals_search_idx to be a GIN index, got: {index_def}"
    );
    assert!(
        lower.contains("search_vector"),
        "expected proposals_search_idx to index search_vector, got: {index_def}"
    );
}

#[tokio::test]
async fn migration_003_rolls_back_cleanly() {
    if skip_integration_tests() {
        eprintln!("SKIP_INTEGRATION_TESTS set; skipping migration rollback test");
        return;
    }

    let (_container, pool) = start_postgres().await;
    apply_migrations(&pool).await;

    assert!(index_exists(&pool, "proposals_search_idx").await);
    assert!(column_exists(&pool, "proposals", "search_vector").await);

    sqlx::raw_sql(ROLLBACK_003)
        .execute(&pool)
        .await
        .expect("failed to roll back 003_add_proposal_search");

    assert!(
        !index_exists(&pool, "proposals_search_idx").await,
        "expected proposals_search_idx to be dropped after rollback"
    );
    assert!(
        !column_exists(&pool, "proposals", "search_vector").await,
        "expected proposals.search_vector to be dropped after rollback"
    );

    // The rest of the schema should remain intact and usable.
    let proposals_exists: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM information_schema.tables \
         WHERE table_schema = 'public' AND table_name = 'proposals'",
    )
    .fetch_one(&pool)
    .await
    .expect("failed to query information_schema.tables");
    assert_eq!(
        proposals_exists, 1,
        "expected proposals table to remain after rollback"
    );

    // A simple query against the remaining schema should still succeed.
    sqlx::query("SELECT COUNT(*) FROM proposals")
        .fetch_one(&pool)
        .await
        .expect("expected proposals table to remain queryable after rollback");
}