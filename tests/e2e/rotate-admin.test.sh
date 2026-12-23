#!/usr/bin/env bash
# End-to-end test for scripts/rotate-admin.sh (#628)
#
# Runs the admin key rotation against testnet and asserts:
#   1. The new admin can perform admin-only actions.
#   2. The old admin is rejected with a NotAdmin error.
#
# Exits non-zero on any assertion failure and cleans up pending transfer state.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
ROTATE_SCRIPT="${REPO_ROOT}/scripts/rotate-admin.sh"

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
NETWORK="${NETWORK:-testnet}"
OLD_ADMIN_SECRET="${OLD_ADMIN_SECRET:-}"
NEW_ADMIN_SECRET="${NEW_ADMIN_SECRET:-}"
ADMIN_CONTRACT_ID="${ADMIN_CONTRACT_ID:-}"

if [[ -z "${OLD_ADMIN_SECRET}" || -z "${NEW_ADMIN_SECRET}" || -z "${ADMIN_CONTRACT_ID}" ]]; then
  echo "ERROR: OLD_ADMIN_SECRET, NEW_ADMIN_SECRET and ADMIN_CONTRACT_ID must be set." >&2
  exit 2
fi

if [[ ! -x "${ROTATE_SCRIPT}" && ! -f "${ROTATE_SCRIPT}" ]]; then
  echo "ERROR: rotation script not found at ${ROTATE_SCRIPT}" >&2
  exit 2
fi

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
PASS_COUNT=0
FAIL_COUNT=0

pass() {
  PASS_COUNT=$((PASS_COUNT + 1))
  echo "  PASS: $1"
}

fail() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  echo "  FAIL: $1" >&2
}

assert_success() {
  local desc="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    pass "${desc}"
  else
    fail "${desc} (expected success, got non-zero exit)"
  fi
}

assert_failure_contains() {
  local desc="$1"
  local needle="$2"
  shift 2
  local output
  if output="$("$@" 2>&1)"; then
    fail "${desc} (expected failure, but command succeeded)"
    return
  fi
  if grep -qi -- "${needle}" <<<"${output}"; then
    pass "${desc}"
  else
    fail "${desc} (expected error containing '${needle}', got: ${output})"
  fi
}

# ---------------------------------------------------------------------------
# Cleanup: cancel any pending transfer state left behind by a failed run
# ---------------------------------------------------------------------------
cleanup() {
  local exit_code=$?
  echo "Cleaning up pending transfer state..."
  if [[ -x "${ROTATE_SCRIPT}" || -f "${ROTATE_SCRIPT}" ]]; then
    # Best-effort cancel; ignore errors so cleanup never masks the test result.
    printf 'y\n' | bash "${ROTATE_SCRIPT}" cancel \
      --network "${NETWORK}" \
      --contract "${ADMIN_CONTRACT_ID}" \
      --admin-secret "${OLD_ADMIN_SECRET}" >/dev/null 2>&1 || true
  fi
  exit "${exit_code}"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Admin-only action probe
# ---------------------------------------------------------------------------
# Performs an admin-only action using the given secret. Returns 0 on success.
admin_action() {
  local secret="$1"
  bash "${ROTATE_SCRIPT}" admin-action \
    --network "${NETWORK}" \
    --contract "${ADMIN_CONTRACT_ID}" \
    --admin-secret "${secret}"
}

# ---------------------------------------------------------------------------
# Test flow
# ---------------------------------------------------------------------------
echo "=== Admin key rotation e2e test (${NETWORK}) ==="

echo "Step 1: Propose admin rotation (old admin -> new admin)"
printf 'y\n' | bash "${ROTATE_SCRIPT}" propose \
  --network "${NETWORK}" \
  --contract "${ADMIN_CONTRACT_ID}" \
  --admin-secret "${OLD_ADMIN_SECRET}" \
  --new-admin-secret "${NEW_ADMIN_SECRET}"
if [[ $? -eq 0 ]]; then
  pass "propose rotation succeeded"
else
  fail "propose rotation failed"
  exit 1
fi

echo "Step 2: Accept admin rotation (new admin)"
printf 'y\n' | bash "${ROTATE_SCRIPT}" accept \
  --network "${NETWORK}" \
  --contract "${ADMIN_CONTRACT_ID}" \
  --admin-secret "${NEW_ADMIN_SECRET}"
if [[ $? -eq 0 ]]; then
  pass "accept rotation succeeded"
else
  fail "accept rotation failed"
  exit 1
fi

echo "Step 3: Assert new admin can perform admin-only action"
assert_success "new admin can perform admin action" admin_action "${NEW_ADMIN_SECRET}"

echo "Step 4: Assert old admin is rejected"
assert_failure_contains "old admin is rejected with NotAdmin" "NotAdmin" admin_action "${OLD_ADMIN_SECRET}"

echo "=== Results: ${PASS_COUNT} passed, ${FAIL_COUNT} failed ==="

if [[ "${FAIL_COUNT}" -ne 0 ]]; then
  exit 1
fi
exit 0