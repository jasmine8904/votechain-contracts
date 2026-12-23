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

# Deploy to the dedicated `staging` environment. (#67)
#
# Uses a blue-green / canary rollout (#598):
#   1. Deploy the new release to a parallel (inactive) target slot.
#   2. Run health checks against the new slot.
#   3. Shift a canary slice of traffic to the new slot and verify it.
#   4. Cut over all traffic to the new slot.
#   5. Auto-revert to the previous slot if any health check or canary
#      verification fails, so a bad release can be shifted away without
#      downtime.
#
# Delegates to scripts/deploy.sh (which writes .env.staging), then mirrors
# the resulting contract IDs into config/staging.toml so the staging config
# file stays in sync with the latest deployment without manual editing.
set -euo pipefail

# ---------------------------------------------------------------------------
# Configuration (overridable via environment)
# ---------------------------------------------------------------------------
STATE_DIR="${DEPLOY_STATE_DIR:-.deploy-state}"
STATE_FILE="${STATE_DIR}/staging-active-slot"
ENV_FILE=".env.staging"
CONFIG_FILE="config/staging.toml"

# Health check / canary tuning.
HEALTH_CHECK_URL="${STAGING_HEALTH_CHECK_URL:-}"
HEALTH_CHECK_RETRIES="${STAGING_HEALTH_CHECK_RETRIES:-10}"
HEALTH_CHECK_INTERVAL="${STAGING_HEALTH_CHECK_INTERVAL:-3}"
CANARY_PERCENT="${STAGING_CANARY_PERCENT:-10}"
CANARY_OBSERVE_SECONDS="${STAGING_CANARY_OBSERVE_SECONDS:-15}"
CANARY_ERROR_THRESHOLD="${STAGING_CANARY_ERROR_THRESHOLD:-5}"

# Traffic router hook. Defaults to a no-op so the script remains usable in
# environments without a load balancer; override with a command that accepts
# `<slot> <percent>` (e.g. an nginx/ALB/Envoy control script).
TRAFFIC_SHIFT_CMD="${STAGING_TRAFFIC_SHIFT_CMD:-}"

log() { echo "[deploy_staging] $*"; }
err() { echo "[deploy_staging] ERROR: $*" >&2; }

mkdir -p "$STATE_DIR"

# ---------------------------------------------------------------------------
# Slot helpers
# ---------------------------------------------------------------------------
# Determine the currently active slot (blue or green). Defaults to blue when
# no prior state exists, so the first deploy targets green.
current_slot() {
  if [[ -f "$STATE_FILE" ]]; then
    local slot
    slot="$(cat "$STATE_FILE" 2>/dev/null || true)"
    case "$slot" in
      blue|green) echo "$slot"; return ;;
    esac
  fi
  echo "blue"
}

other_slot() {
  if [[ "$1" == "blue" ]]; then echo "green"; else echo "blue"; fi
}

# Shift traffic to a slot. `percent` is 0-100; 100 means full cutover.
shift_traffic() {
  local slot="$1" percent="$2"
  log "Shifting ${percent}% of traffic to slot '${slot}'"
  if [[ -n "$TRAFFIC_SHIFT_CMD" ]]; then
    # shellcheck disable=SC2086
    $TRAFFIC_SHIFT_CMD "$slot" "$percent"
  else
    log "(no traffic router configured; recording desired routing state only)"
  fi
  echo "${slot}:${percent}" > "${STATE_DIR}/staging-routing"
}

# Health check against the target slot. Returns non-zero on failure.
health_check() {
  local slot="$1"
  if [[ -z "$HEALTH_CHECK_URL" ]]; then
    log "No STAGING_HEALTH_CHECK_URL configured; skipping HTTP health check for slot '${slot}'"
    return 0
  fi
  local url="${HEALTH_CHECK_URL}"
  # Allow the URL to be templated with the slot name.
  url="${url//\{slot\}/${slot}}"

  local attempt=1
  while (( attempt <= HEALTH_CHECK_RETRIES )); do
    if curl -fsS --max-time 5 "$url" >/dev/null 2>&1; then
      log "Health check passed for slot '${slot}' (attempt ${attempt})"
      return 0
    fi
    log "Health check failed for slot '${slot}' (attempt ${attempt}/${HEALTH_CHECK_RETRIES})"
    sleep "$HEALTH_CHECK_INTERVAL"
    attempt=$((attempt + 1))
  done
  err "Health check failed for slot '${slot}' after ${HEALTH_CHECK_RETRIES} attempts"
  return 1
}

# Observe canary traffic for a window and fail if the error rate exceeds the
# configured threshold. Uses the health endpoint as a proxy when no metrics
# endpoint is available.
verify_canary() {
  local slot="$1"
  if [[ -z "$HEALTH_CHECK_URL" ]]; then
    log "No STAGING_HEALTH_CHECK_URL configured; skipping canary observation"
    return 0
  fi
  local url="${HEALTH_CHECK_URL//\{slot\}/${slot}}"
  local failures=0
  local samples=0
  local deadline=$(( $(date +%s) + CANARY_OBSERVE_SECONDS ))

  while (( $(date +%s) < deadline )); do
    samples=$((samples + 1))
    if ! curl -fsS --max-time 5 "$url" >/dev/null 2>&1; then
      failures=$((failures + 1))
      log "Canary probe failed (${failures}/${CANARY_ERROR_THRESHOLD})"
      if (( failures >= CANARY_ERROR_THRESHOLD )); then
        err "Canary error threshold exceeded for slot '${slot}'"
        return 1
      fi
    fi
    sleep 1
  done

  log "Canary observation complete for slot '${slot}' (${samples} samples, ${failures} failures)"
  return 0
}

# Auto-revert: point all traffic back at the previous slot.
revert_to() {
  local slot="$1"
  err "Reverting traffic to previous slot '${slot}'"
  shift_traffic "$slot" 100 || err "Failed to shift traffic during revert"
  echo "$slot" > "$STATE_FILE"
}

# ---------------------------------------------------------------------------
# Rollout
# ---------------------------------------------------------------------------
ACTIVE_SLOT="$(current_slot)"
TARGET_SLOT="$(other_slot "$ACTIVE_SLOT")"

log "Active slot: ${ACTIVE_SLOT}; deploying new release to parallel slot: ${TARGET_SLOT}"

# 1. Deploy to the parallel target slot.
if ! DEPLOY_SLOT="$TARGET_SLOT" NETWORK=staging ./scripts/deploy.sh; then
  err "Deployment to slot '${TARGET_SLOT}' failed; active slot '${ACTIVE_SLOT}' is untouched"
  exit 1
fi

# 2. Health check the new slot before sending it any traffic.
if ! health_check "$TARGET_SLOT"; then
  err "New slot '${TARGET_SLOT}' failed health checks; auto-reverting"
  revert_to "$ACTIVE_SLOT"
  exit 1
fi

# 3. Shift a canary slice of traffic and verify it.
shift_traffic "$TARGET_SLOT" "$CANARY_PERCENT"
if ! verify_canary "$TARGET_SLOT"; then
  err "Canary verification failed; auto-reverting to slot '${ACTIVE_SLOT}'"
  revert_to "$ACTIVE_SLOT"
  exit 1
fi

# 4. Cut over all traffic to the new slot.
shift_traffic "$TARGET_SLOT" 100
if ! health_check "$TARGET_SLOT"; then
  err "Post-cutover health check failed; auto-reverting to slot '${ACTIVE_SLOT}'"
  revert_to "$ACTIVE_SLOT"
  exit 1
fi

echo "$TARGET_SLOT" > "$STATE_FILE"
log "Cutover complete: slot '${TARGET_SLOT}' is now active"

# ---------------------------------------------------------------------------
# Sync contract IDs into staging config
# ---------------------------------------------------------------------------
if [[ -f "$ENV_FILE" && -f "$CONFIG_FILE" ]]; then
  # shellcheck source=/dev/null
  source "$ENV_FILE"

  if [[ -n "${GOVERNANCE_CONTRACT_ID:-}" ]]; then
    sed -i.bak "s/^governance = .*/governance = \"${GOVERNANCE_CONTRACT_ID}\"/" "$CONFIG_FILE"
  fi
  if [[ -n "${TOKEN_CONTRACT_ID:-}" ]]; then
    sed -i.bak "s/^token = .*/token = \"${TOKEN_CONTRACT_ID}\"/" "$CONFIG_FILE"
  fi
  rm -f "${CONFIG_FILE}.bak"

  echo "Contract addresses written to $CONFIG_FILE"
fi