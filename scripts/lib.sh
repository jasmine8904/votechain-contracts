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

# Shared helpers for VoteChain deploy scripts. Source this file:
#   source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# get_passphrase <network>
# Prints the Stellar network passphrase for the given network name.
# If STELLAR_NETWORK_PASSPHRASE is set, it takes precedence (manual override).
# Returns non-zero with a clear error for unknown network names.
get_passphrase() {
  local network="${1:-}"
  if [ -n "${STELLAR_NETWORK_PASSPHRASE:-}" ]; then
    echo "$STELLAR_NETWORK_PASSPHRASE"
    return 0
  fi
  case "$network" in
    local|standalone) echo "Standalone Network ; February 2017" ;;
    testnet)          echo "Test SDF Network ; September 2015" ;;
    mainnet|public)   echo "Public Global Stellar Network ; September 2015" ;;
    *)
      echo "ERROR: Unknown network '$network'. Supported networks: local, testnet, mainnet." >&2
      echo "       Set STELLAR_NETWORK_PASSPHRASE to override manually." >&2
      return 1
      ;;
  esac
}

# ---------------------------------------------------------------------------
# Blue-green / canary deployment helpers
#
# The backend is deployed to named "slots" (e.g. blue, green, canary). Each
# slot is a parallel target with its own URL and health endpoint. Traffic is
# switched by updating a single pointer file (the "active slot") that the
# reverse proxy / load balancer reads, so cut-over and rollback are atomic and
# require no downtime.
#
# Environment overrides (all optional):
#   DEPLOY_STATE_DIR       Directory holding slot state (default: .deploy-state)
#   DEPLOY_HEALTH_RETRIES  Health check attempts (default: 10)
#   DEPLOY_HEALTH_DELAY    Seconds between health checks (default: 3)
#   DEPLOY_CANARY_PERCENT  Canary traffic percentage (default: 10)
#   DEPLOY_CANARY_VERIFY   Seconds to observe canary before full cut-over (default: 30)
# ---------------------------------------------------------------------------

DEPLOY_STATE_DIR="${DEPLOY_STATE_DIR:-.deploy-state}"
DEPLOY_HEALTH_RETRIES="${DEPLOY_HEALTH_RETRIES:-10}"
DEPLOY_HEALTH_DELAY="${DEPLOY_HEALTH_DELAY:-3}"
DEPLOY_CANARY_PERCENT="${DEPLOY_CANARY_PERCENT:-10}"
DEPLOY_CANARY_VERIFY="${DEPLOY_CANARY_VERIFY:-30}"

_deploy_state_file() {
  echo "${DEPLOY_STATE_DIR}/active-slot"
}

_deploy_slot_file() {
  local slot="$1"
  echo "${DEPLOY_STATE_DIR}/slot-${slot}.url"
}

# deploy_to_slot <slot> <deploy-command...>
# Runs the given deploy command against a parallel target identified by <slot>.
# The command receives DEPLOY_SLOT and DEPLOY_SLOT_URL in its environment and
# must print the slot's base URL on stdout. The URL is recorded in state so
# later health checks and traffic switches can find it.
deploy_to_slot() {
  local slot="${1:-}"
  shift || true
  if [ -z "$slot" ]; then
    echo "ERROR: deploy_to_slot requires a slot name (e.g. blue, green, canary)." >&2
    return 1
  fi
  if [ "$#" -eq 0 ]; then
    echo "ERROR: deploy_to_slot requires a deploy command." >&2
    return 1
  fi
  mkdir -p "$DEPLOY_STATE_DIR"
  local slot_url
  slot_url="$(DEPLOY_SLOT="$slot" "$@")" || {
    echo "ERROR: deploy command failed for slot '$slot'." >&2
    return 1
  }
  slot_url="$(printf '%s' "$slot_url" | tail -n 1 | tr -d '[:space:]')"
  if [ -z "$slot_url" ]; then
    echo "ERROR: deploy command for slot '$slot' did not report a URL." >&2
    return 1
  fi
  printf '%s\n' "$slot_url" > "$(_deploy_slot_file "$slot")"
  echo "Deployed slot '$slot' at $slot_url"
}

# health_check_slot <slot>
# Polls the slot's health endpoint until it responds 2xx or retries are
# exhausted. Returns non-zero if the slot never becomes healthy.
health_check_slot() {
  local slot="${1:-}"
  local slot_file
  slot_file="$(_deploy_slot_file "$slot")"
  if [ ! -f "$slot_file" ]; then
    echo "ERROR: Unknown slot '$slot' (no state at $slot_file)." >&2
    return 1
  fi
  local slot_url
  slot_url="$(cat "$slot_file")"
  local health_url="${slot_url%/}/health"
  local attempt=1
  while [ "$attempt" -le "$DEPLOY_HEALTH_RETRIES" ]; do
    if command -v curl >/dev/null 2>&1; then
      if curl -fsS --max-time 5 "$health_url" >/dev/null 2>&1; then
        echo "Slot '$slot' is healthy ($health_url)."
        return 0
      fi
    else
      echo "ERROR: curl is required for health checks." >&2
      return 1
    fi
    echo "Health check $attempt/$DEPLOY_HEALTH_RETRIES failed for slot '$slot'; retrying in ${DEPLOY_HEALTH_DELAY}s..."
    sleep "$DEPLOY_HEALTH_DELAY"
    attempt=$((attempt + 1))
  done
  echo "ERROR: Slot '$slot' failed health checks after $DEPLOY_HEALTH_RETRIES attempts." >&2
  return 1
}

# switch_traffic <slot> [percent]
# Atomically points traffic at <slot>. When [percent] is given (0-100) the
# slot is recorded as a canary receiving that share of traffic; otherwise the
# slot becomes the sole active target. The pointer file is replaced via a
# temp file + mv so readers never observe a partial write.
switch_traffic() {
  local slot="${1:-}"
  local percent="${2:-100}"
  if [ -z "$slot" ]; then
    echo "ERROR: switch_traffic requires a slot name." >&2
    return 1
  fi
  if [ ! -f "$(_deploy_slot_file "$slot")" ]; then
    echo "ERROR: Cannot switch traffic to unknown slot '$slot'." >&2
    return 1
  fi
  case "$percent" in
    ''|*[!0-9]*)
      echo "ERROR: Traffic percentage must be an integer between 0 and 100." >&2
      return 1
      ;;
  esac
  if [ "$percent" -lt 0 ] || [ "$percent" -gt 100 ]; then
    echo "ERROR: Traffic percentage must be between 0 and 100." >&2
    return 1
  fi
  mkdir -p "$DEPLOY_STATE_DIR"
  local state_file tmp_file
  state_file="$(_deploy_state_file)"
  tmp_file="${state_file}.tmp.$$"
  printf '%s %s\n' "$slot" "$percent" > "$tmp_file"
  mv -f "$tmp_file" "$state_file"
  echo "Traffic switched: slot '$slot' at ${percent}%."
}

# rollback_slot <previous-slot>
# Reverts traffic to <previous-slot> (typically the last known-good slot).
# Used both manually and automatically when a canary fails verification.
rollback_slot() {
  local previous="${1:-}"
  if [ -z "$previous" ]; then
    echo "ERROR: rollback_slot requires the slot to revert to." >&2
    return 1
  fi
  if [ ! -f "$(_deploy_slot_file "$previous")" ]; then
    echo "ERROR: Cannot roll back to unknown slot '$previous'." >&2
    return 1
  fi
  switch_traffic "$previous" 100
  echo "Rolled back to slot '$previous'."
}

# canary_rollout <canary-slot> <stable-slot>
# Shifts a small share of traffic to <canary-slot>, verifies its health, and
# either promotes it to 100% or automatically reverts to <stable-slot>.
canary_rollout() {
  local canary="${1:-}"
  local stable="${2:-}"
  if [ -z "$canary" ] || [ -z "$stable" ]; then
    echo "ERROR: canary_rollout requires <canary-slot> and <stable-slot>." >&2
    return 1
  fi
  switch_traffic "$canary" "$DEPLOY_CANARY_PERCENT"
  echo "Observing canary '$canary' for ${DEPLOY_CANARY_VERIFY}s..."
  sleep "$DEPLOY_CANARY_VERIFY"
  if health_check_slot "$canary"; then
    switch_traffic "$canary" 100
    echo "Canary '$canary' promoted to 100%."
    return 0
  fi
  echo "ERROR: Canary '$canary' failed verification; reverting to '$stable'." >&2
  rollback_slot "$stable"
  return 1
}
