#!/usr/bin/env bash
# Copyright 2024 VoteChain Contributors
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

# Pre-deployment database migration check for the VoteChain indexer. (#275)
#
# Runs `sqlx migrate info` to detect pending migrations before the backend
# (or indexer) starts.  If unapplied migrations exist the script:
#
#   - In interactive mode (TTY): prompts for confirmation before applying.
#   - In non-interactive mode (CI / no TTY): applies automatically unless
#     SKIP_MIGRATION_CONFIRMATION is set to "no", in which case it aborts
#     the deployment so a human can investigate.
#
# Migrations are applied atomically via `sqlx migrate run` inside a single
# transaction.  If any migration fails the script exits non-zero and the
# calling deploy step should not proceed.
#
# Usage:
#   ./scripts/check-db-migrations.sh                         # interactive
#   DATABASE_URL=... ./scripts/check-db-migrations.sh         # non-interactive (CI)
#   SKIP_MIGRATION_CONFIRMATION=no ./scripts/check-db-migrations.sh  # always abort on pending
#
# Environment variables:
#   DATABASE_URL              — PostgreSQL connection string (required)
#   SKIP_MIGRATION_CONFIRMATION — "yes" (default in CI) to auto-apply,
#                                  "no" to abort on pending migrations
#   MIGRATION_SOURCE          — path to migration files (default: indexer/migrations)
#   SCHEMA_DOC                — path to the schema reference doc
#                               (default: docs/indexer-schema.md)
#   SCHEMA_DOC_CHECK          — "1" to run only the schema/doc drift check
#                               (equivalent to passing --check-schema-doc)
#
# Schema/doc drift check (#668):
#   ./scripts/check-db-migrations.sh --check-schema-doc
#   SCHEMA_DOC_CHECK=1 ./scripts/check-db-migrations.sh
#
#   Parses every migration in MIGRATION_SOURCE for CREATE TABLE columns and
#   ALTER TABLE ... ADD COLUMN statements, extracts table.column pairs and
#   verifies each one is documented in SCHEMA_DOC.  Exits non-zero with the
#   list of undocumented columns when drift is found.  This mode does not
#   require DATABASE_URL or the sqlx CLI.
set -euo pipefail

MIGRATION_SOURCE="${MIGRATION_SOURCE:-indexer/migrations}"
SCHEMA_DOC="${SCHEMA_DOC:-docs/indexer-schema.md}"
SCHEMA_DOC_CHECK="${SCHEMA_DOC_CHECK:-0}"

# ── Helpers ──────────────────────────────────────────────────────────────────
info()    { echo "ℹ️  $*"; }
success() { echo "✅  $*"; }
warn()    { echo "⚠️  $*"; }
error()   { echo "❌  $*" >&2; }

# ── Schema/doc drift check (#668) ────────────────────────────────────────────
# Prints "table.column" pairs (one per line) extracted from the migration SQL.
extract_schema_columns() {
  local sql_dir="$1"
  local file

  shopt -s nullglob
  for file in "$sql_dir"/*.sql; do
    awk '
      function trim(s) {
        gsub(/^[ \t\r\n]+/, "", s)
        gsub(/[ \t\r\n]+$/, "", s)
        return s
      }
      function emit(tbl, col) {
        tbl = tolower(trim(tbl))
        col = tolower(trim(col))
        gsub(/"/, "", tbl)
        gsub(/"/, "", col)
        if (tbl != "" && col != "") print tbl "." col
      }
      BEGIN {
        in_create = 0
        in_alter = 0
        table = ""
        depth = 0
      }
      {
        line = $0
        # Strip SQL line comments.
        sub(/--.*$/, "", line)
        low = tolower(line)

        if (!in_create && !in_alter) {
          if (match(low, /create[ \t]+table[ \t]+(if[ \t]+not[ \t]+exists[ \t]+)?/)) {
            rest = substr(line, RSTART + RLENGTH)
            # Table name is the first identifier token.
            if (match(rest, /^[A-Za-z_][A-Za-z0-9_]*/)) {
              table = substr(rest, RSTART, RLENGTH)
              in_create = 1
              depth = 0
            }
          } else if (match(low, /alter[ \t]+table[ \t]+(if[ \t]+exists[ \t]+)?/)) {
            rest = substr(line, RSTART + RLENGTH)
            if (match(rest, /^[A-Za-z_][A-Za-z0-9_]*/)) {
              table = substr(rest, RSTART, RLENGTH)
              in_alter = 1
            }
          }
        }

        if (in_create) {
          # Track parenthesis depth to know when the column list ends.
          opens = gsub(/\(/, "(", line)
          closes = gsub(/\)/, ")", line)
          depth += opens - closes

          # Only inspect lines at the top level of the column list.
          if (depth >= 1) {
            candidate = line
            # Remove leading "(" and trailing ")" / ",".
            sub(/^[ \t]*\(/, "", candidate)
            sub(/\)[ \t]*;?[ \t]*$/, "", candidate)
            sub(/,[ \t]*$/, "", candidate)
            candidate = trim(candidate)
            clow = tolower(candidate)
            # Skip table constraints and blank lines.
            if (candidate != "" &&
                clow !~ /^(primary|unique|foreign|constraint|check|exclude)[ \t(]/) {
              if (match(candidate, /^"?[A-Za-z_][A-Za-z0-9_]*"?/)) {
                col = substr(candidate, RSTART, RLENGTH)
                emit(table, col)
              }
            }
          }

          if (depth <= 0) {
            in_create = 0
            table = ""
            depth = 0
          }
        } else if (in_alter) {
          if (match(low, /add[ \t]+column[ \t]+(if[ \t]+not[ \t]+exists[ \t]+)?/)) {
            rest = substr(line, RSTART + RLENGTH)
            if (match(rest, /^"?[A-Za-z_][A-Za-z0-9_]*"?/)) {
              emit(table, substr(rest, RSTART, RLENGTH))
            }
          }
          if (line ~ /;/) {
            in_alter = 0
            table = ""
          }
        }
      }
    ' "$file"
  done
  shopt -u nullglob
}

run_schema_doc_check() {
  if [[ ! -d "$MIGRATION_SOURCE" ]]; then
    error "Migration source directory '$MIGRATION_SOURCE' not found."
    exit 1
  fi

  if [[ ! -f "$SCHEMA_DOC" ]]; then
    error "Schema doc '$SCHEMA_DOC' not found."
    exit 1
  fi

  info "Checking schema doc drift..."
  info "  Migrations: $MIGRATION_SOURCE"
  info "  Schema doc: $SCHEMA_DOC"

  local doc_lower
  doc_lower=$(tr '[:upper:]' '[:lower:]' < "$SCHEMA_DOC")

  local missing=()
  local pair table col
  while IFS= read -r pair; do
    [[ -z "$pair" ]] && continue
    table="${pair%%.*}"
    col="${pair#*.}"
    # A column is considered documented if the doc mentions the column name
    # (as a whole word) and the table name somewhere in the document.
    if ! grep -Eq "(^|[^a-z0-9_])${col}([^a-z0-9_]|$)" <<<"$doc_lower" ||
       ! grep -Eq "(^|[^a-z0-9_])${table}([^a-z0-9_]|$)" <<<"$doc_lower"; then
      missing+=("$pair")
    fi
  done < <(extract_schema_columns "$MIGRATION_SOURCE" | sort -u)

  if [[ "${#missing[@]}" -gt 0 ]]; then
    error "Schema/doc drift detected: ${#missing[@]} column(s) in migrations are not documented in $SCHEMA_DOC:"
    for pair in "${missing[@]}"; do
      error "  - $pair"
    done
    error "Update $SCHEMA_DOC to document the columns above."
    exit 1
  fi

  success "Schema doc is in sync with migrations."
  exit 0
}

# ── Mode selection ───────────────────────────────────────────────────────────
for arg in "$@"; do
  case "$arg" in
    --check-schema-doc)
      SCHEMA_DOC_CHECK=1
      ;;
    *)
      error "Unknown argument: $arg"
      exit 1
      ;;
  esac
done

if [[ "$SCHEMA_DOC_CHECK" == "1" ]]; then
  run_schema_doc_check
fi

# ── Pre-flight ───────────────────────────────────────────────────────────────
if [[ -z "${DATABASE_URL:-}" ]]; then
  error "DATABASE_URL is not set. Export it before running this script."
  exit 1
fi

if ! command -v sqlx &>/dev/null; then
  error "sqlx CLI not found. Install with: cargo install sqlx-cli --no-default-features --features postgres"
  exit 1
fi

if [[ ! -d "$MIGRATION_SOURCE" ]]; then
  error "Migration source directory '$MIGRATION_SOURCE' not found."
  exit 1
fi

# ── Check migration status ──────────────────────────────────────────────────
info "Checking database migration status..."
info "  Database: $(echo "$DATABASE_URL" | sed 's/:[^:@]*@/:***@/')"
info "  Source:   $MIGRATION_SOURCE"

# `sqlx migrate info` output contains a status column with "Applied" or
# "Pending" for each migration.  We grep for "Pending" to detect unapplied
# migrations.
MIGRATION_OUTPUT=$(sqlx migrate info --database-url "$DATABASE_URL" --source "$MIGRATION_SOURCE" 2>&1)

echo "$MIGRATION_OUTPUT"

PENDING_COUNT=$(echo "$MIGRATION_OUTPUT" | grep -c "Pending" || true)

if [[ "$PENDING_COUNT" -eq 0 ]]; then
  success "No pending migrations. Database schema is up to date."
  exit 0
fi

warn "$PENDING_COUNT pending migration(s) detected."

# ── Confirmation gate ────────────────────────────────────────────────────────
SKIP_CONFIRM="${SKIP_MIGRATION_CONFIRMATION:-yes}"

if [[ "$SKIP_CONFIRM" == "no" ]]; then
  error "Pending migrations detected and SKIP_MIGRATION_CONFIRMATION=no. Aborting deployment."
  error "Apply migrations manually or re-run with SKIP_MIGRATION_CONFIRMATION=yes."
  exit 1
fi

if [[ -t 0 ]]; then
  # Interactive mode — prompt for confirmation
  echo ""
  read -r -p "Apply $PENDING_COUNT pending migration(s) now? This will modify the database. [yes/no]: " answer
  if [[ "$answer" != "yes" ]]; then
    error "Migration aborted by user. Deployment cannot proceed with pending migrations."
    exit 1
  fi
else
  # Non-interactive (CI) mode — auto-apply
  info "Non-interactive mode: auto-applying pending migrations."
fi

# ── Apply migrations atomically ─────────────────────────────────────────────
info "Applying pending migrations..."

if ! sqlx migrate run --database-url "$DATABASE_URL" --source "$MIGRATION_SOURCE"; then
  error "Migration failed! The database may be in a partially-applied state."
  error "If a migration was applied but the deploy failed, use the rollback procedure"
  error "documented in indexer/migrations/README.md to restore the previous schema."
  exit 1
fi

# ── Verify ───────────────────────────────────────────────────────────────────
info "Verifying migration status post-apply..."

POST_MIGRATION_OUTPUT=$(sqlx migrate info --database-url "$DATABASE_URL" --source "$MIGRATION_SOURCE" 2>&1)
POST_PENDING_COUNT=$(echo "$POST_MIGRATION_OUTPUT" | grep -c "Pending" || true)

if [[ "$POST_PENDING_COUNT" -gt 0 ]]; then
  error "Migrations applied but $POST_PENDING_COUNT migration(s) still pending."
  error "This may indicate a partial failure. Check the database state manually."
  exit 1
fi

success "All migrations applied successfully. Database schema is up to date."
