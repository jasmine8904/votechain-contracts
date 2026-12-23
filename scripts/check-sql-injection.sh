#!/usr/bin/env bash
#
# Copyright 2025 Stellar Indexer Contributors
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
#
# SEC-013: SQL injection audit verification.
#
# See docs/security/SEC-013-sql-injection-audit.md for the full audit.
#
# This script enforces two guarantees in CI:
#   1. sqlx offline query metadata is up to date (SQLX_OFFLINE=true cargo sqlx
#      prepare --check). A new or modified query without refreshed metadata
#      fails the build.
#   2. No Rust source under indexer/src, api/src or backend/src builds SQL by
#      string concatenation or interpolation (format!, concat!, `+`,
#      .push_str/.push) and hands it to sqlx::query / query_as / query_scalar /
#      query_unchecked.
#
# Usage: scripts/check-sql-injection.sh
# Exit codes: 0 = clean, 1 = violation(s) found.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

RED='\033[0;31m'
YELLOW='\033[0;33m'
GREEN='\033[0;32m'
NC='\033[0m'

fail=0

# ---------------------------------------------------------------------------
# (a) sqlx offline query verification
# ---------------------------------------------------------------------------
echo "==> SEC-013: verifying sqlx offline query metadata..."

if ! command -v cargo >/dev/null 2>&1; then
  echo -e "${RED}ERROR: cargo not found on PATH; cannot run sqlx offline verification.${NC}" >&2
  exit 1
fi

if ! cargo sqlx --version >/dev/null 2>&1; then
  echo -e "${RED}ERROR: cargo-sqlx is not installed.${NC}" >&2
  echo "Install it with: cargo install sqlx-cli --no-default-features --features postgres" >&2
  exit 1
fi

if ! SQLX_OFFLINE=true cargo sqlx prepare --check --manifest-path indexer/Cargo.toml; then
  echo -e "${RED}ERROR: sqlx offline query metadata is out of date.${NC}" >&2
  echo "A query was added or changed without refreshing .sqlx/ metadata." >&2
  echo "Remediation: run 'cargo sqlx prepare --manifest-path indexer/Cargo.toml' and commit the updated .sqlx/ directory." >&2
  fail=1
else
  echo -e "${GREEN}OK: sqlx offline query metadata is up to date.${NC}"
fi

# ---------------------------------------------------------------------------
# (b) grep guard against string-concatenated / interpolated SQL
# ---------------------------------------------------------------------------
echo "==> SEC-013: scanning Rust sources for string-built SQL..."

SCAN_DIRS=()
for d in indexer/src api/src backend/src; do
  if [ -d "$d" ]; then
    SCAN_DIRS+=("$d")
  fi
done

if [ "${#SCAN_DIRS[@]}" -eq 0 ]; then
  echo -e "${YELLOW}WARNING: none of indexer/src, api/src, backend/src exist; skipping grep guard.${NC}"
else
  # Collect Rust files.
  mapfile -t RS_FILES < <(find "${SCAN_DIRS[@]}" -type f -name '*.rs' | sort)

  # Known-safe non-SQL format!/concat! usages (e.g. Horizon URL construction).
  # Each entry is an extended-regex matched against the source line; matching
  # lines are skipped by the guard.
  SAFE_PATTERNS=(
    'horizon'
    'HORIZON'
    'https?://'
    'url::Url'
    'Url::parse'
    'format!\("[^"]*\{[^}]*\}[^"]*"\)\s*//\s*safe:'
  )

  is_safe_line() {
    local line="$1"
    local pat
    for pat in "${SAFE_PATTERNS[@]}"; do
      if printf '%s' "$line" | grep -Eq -- "$pat"; then
        return 0
      fi
    done
    return 1
  }

  # Strip line comments and block-comment-only lines so comments are excluded.
  strip_comment() {
    local line="$1"
    # Remove trailing // comment (naive but sufficient for guard purposes;
    # avoids stripping "//" inside a string literal by requiring a preceding
    # space or start-of-line).
    printf '%s' "$line" | sed -E 's@(^|[[:space:]])//.*$@\1@'
  }

  violations=0

  for file in "${RS_FILES[@]}"; do
    # Track whether we are inside a block comment.
    in_block_comment=0
    lineno=0

    while IFS= read -r raw_line || [ -n "$raw_line" ]; do
      lineno=$((lineno + 1))

      line="$raw_line"

      # Handle block comments (/* ... */), including multi-line.
      if [ "$in_block_comment" -eq 1 ]; then
        if printf '%s' "$line" | grep -q '\*/'; then
          in_block_comment=0
          line="${line#*\*/}"
        else
          continue
        fi
      fi
      if printf '%s' "$line" | grep -q '/\*'; then
        # If the block comment closes on the same line, keep the remainder.
        if printf '%s' "$line" | grep -q '\*/'; then
          line="$(printf '%s' "$line" | sed -E 's@/\*.*\*/@@')"
        else
          in_block_comment=1
          line="${line%%/\**}"
        fi
      fi

      # Skip pure comment lines.
      stripped="$(strip_comment "$line")"
      if [ -z "$(printf '%s' "$stripped" | tr -d '[:space:]')" ]; then
        continue
      fi

      # Skip known-safe non-SQL usages.
      if is_safe_line "$stripped"; then
        continue
      fi

      # Detect SQL string construction patterns.
      matched=0
      reason=""

      # format! / concat! building a string that looks like SQL or is passed
      # to a sqlx query macro/function.
      if printf '%s' "$stripped" | grep -Eq 'format!|concat!'; then
        if printf '%s' "$stripped" | grep -Eiq '(select|insert|update|delete|from|where|join|values|set|order by|group by|limit|offset|create table|alter table|drop table)'; then
          matched=1
          reason="format!/concat! used to build SQL"
        elif printf '%s' "$stripped" | grep -Eq 'sqlx::(query|query_as|query_scalar|query_unchecked)'; then
          matched=1
          reason="format!/concat! passed to sqlx query"
        fi
      fi

      # `+` string concatenation involving SQL keywords or sqlx query.
      if [ "$matched" -eq 0 ] && printf '%s' "$stripped" | grep -Eq '\+'; then
        if printf '%s' "$stripped" | grep -Eiq '(select|insert|update|delete|from|where|join|values|order by|group by|limit|offset)'; then
          matched=1
          reason="'+' string concatenation used to build SQL"
        fi
      fi

      # .push_str / .push building a string passed to sqlx query.
      if [ "$matched" -eq 0 ] && printf '%s' "$stripped" | grep -Eq '\.(push_str|push)\s*\('; then
        if printf '%s' "$stripped" | grep -Eiq '(select|insert|update|delete|from|where|join|values|order by|group by|limit|offset)'; then
          matched=1
          reason=".push_str/.push used to build SQL"
        fi
      fi

      if [ "$matched" -eq 1 ]; then
        echo -e "${RED}VIOLATION${NC} ${file}:${lineno}: ${reason}"
        echo "    ${raw_line}"
        violations=$((violations + 1))
      fi
    done < "$file"
  done

  if [ "$violations" -gt 0 ]; then
    echo -e "${RED}ERROR: found ${violations} potential SQL injection violation(s).${NC}" >&2
    echo "Remediation: use parameterized queries with \$1/\$2 placeholders and .bind(), e.g.:" >&2
    echo "    sqlx::query(\"SELECT * FROM accounts WHERE id = \$1\").bind(id)" >&2
    echo "Never build SQL with format!, concat!, '+', or .push_str/.push." >&2
    fail=1
  else
    echo -e "${GREEN}OK: no string-concatenated SQL detected.${NC}"
  fi
fi

if [ "$fail" -ne 0 ]; then
  echo -e "${RED}SEC-013 check FAILED.${NC}" >&2
  exit 1
fi

echo -e "${GREEN}SEC-013 check PASSED.${NC}"
exit 0