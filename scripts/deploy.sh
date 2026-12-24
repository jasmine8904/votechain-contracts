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

# Deploy governance and token contracts to the selected NETWORK using a
# blue-green rollout: the new release is deployed to a parallel slot, health
# checked, and traffic is only cut over once the checks pass. A failed canary
# or health check automatically reverts traffic to the previous slot.
# Usage: NETWORK=testnet ./scripts/deploy.sh
# Contract IDs are written to .env.<NETWORK> after a successful deploy.
set -euo pipefail

# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

NETWORK="${NETWORK:-local}"
CONFIG="config/${NETWORK}.toml"
ENV_FILE=".env.${NETWORK}"
SLOT_STATE_FILE=".deploy.${NETWORK}.slot"
HEALTH_CHECK_ATTEMPTS="${HEALTH_CHECK_ATTEMPTS:-5}"
HEALTH_CHECK_INTERVAL="${HEALTH_CHECK_INTERVAL:-2}"
CANARY_PERCENT="${CANARY_PERCENT:-10}"

if [[ ! -f "$CONFIG" ]]; then
  echo "Error: config file '$CONFIG' not found. Valid values: local, testnet, mainnet" >&2
  exit 1
fi

rpc_url=$(grep 'rpc_url' "$CONFIG" | sed 's/.*= *"\(.*\)"/\1/')
passphrase="${STELLAR_NETWORK_PASSPHRASE:-$(grep 'network_passphrase' "$CONFIG" | sed 's/.*= *"\(.*\)"/\1/' || true)}"
if [[ -z "$passphrase" ]]; then
  passphrase=$(get_passphrase "$NETWORK")
fi

# --- Blue-green / canary rollout helpers -------------------------------------

# get_active_slot <state_file>
# Prints the currently active slot ("blue" or "green"); defaults to "blue".
get_active_slot() {
  local state_file="$1"
  if [[ -f "$state_file" ]]; then
    local slot
    slot=$(tr -d '[:space:]' < "$state_file")
    if [[ "$slot" == "blue" || "$slot" == "green" ]]; then
      echo "$slot"
      return 0
    fi
  fi
  echo "blue"
}

# next_slot <slot>
# Returns the parallel slot for the given slot.
next_slot() {
  if [[ "$1" == "blue" ]]; then
    echo "green"
  else
    echo "blue"
  fi
}

# health_check <rpc_url> <passphrase> <token_id> <governance_id> <attempts> <interval>
# Verifies the deployed contracts respond on the target slot. Retries up to
# <attempts> times, sleeping <interval> seconds between attempts.
health_check() {
  local rpc_url="$1" passphrase="$2" token_id="$3" governance_id="$4"
  local attempts="$5" interval="$6"
  local attempt=1

  while (( attempt <= attempts )); do
    if stellar contract invoke \
        --id "$token_id" \
        --rpc-url "$rpc_url" \
        --network-passphrase "$passphrase" \
        -- name >/dev/null 2>&1 \
      && stellar contract invoke \
        --id "$governance_id" \
        --rpc-url "$rpc_url" \
        --network-passphrase "$passphrase" \
        -- name >/dev/null 2>&1; then
      echo "Health check passed (attempt ${attempt}/${attempts})."
      return 0
    fi
    echo "Health check attempt ${attempt}/${attempts} failed; retrying in ${interval}s..." >&2
    sleep "$interval"
    attempt=$((attempt + 1))
  done

  return 1
}

# switch_traffic <from_slot> <to_slot> <percent> <state_file>
# Shifts <percent> of traffic from <from_slot> to <to_slot>. When <percent> is
# 100 the state file is updated so <to_slot> becomes the active slot.
switch_traffic() {
  local from_slot="$1" to_slot="$2" percent="$3" state_file="$4"

  if [[ -n "${TRAFFIC_SWITCH_CMD:-}" ]]; then
    # Optional external hook (e.g. load balancer / DNS update).
    "$TRAFFIC_SWITCH_CMD" "$from_slot" "$to_slot" "$percent"
  fi

  if (( percent >= 100 )); then
    echo "$to_slot" > "$state_file"
  fi
  echo "Traffic: ${percent}% -> slot '${to_slot}' (from '${from_slot}')."
}

# rollback <slot> <state_file>
# Reverts traffic to the given (previous) slot and records it as active.
rollback() {
  local slot="$1" state_file="$2"
  echo "$slot" > "$state_file"
  if [[ -n "${TRAFFIC_SWITCH_CMD:-}" ]]; then
    "$TRAFFIC_SWITCH_CMD" "$(next_slot "$slot")" "$slot" 100
  fi
  echo "Rolled back traffic to slot '${slot}'."
}

echo "Deploying to: $NETWORK  (RPC: $rpc_url)"

stellar contract build

_deploy() {
  local wasm="$1"
  stellar contract deploy \
    --wasm "$wasm" \
    --rpc-url "$rpc_url" \
    --network-passphrase "$passphrase"
}

# Determine the active slot (blue or green) and the parallel target slot.
ACTIVE_SLOT=$(get_active_slot "$SLOT_STATE_FILE")
TARGET_SLOT=$(next_slot "$ACTIVE_SLOT")
echo "Active slot: $ACTIVE_SLOT  ->  deploying new release to slot: $TARGET_SLOT"

# Deploy the new release to the parallel (inactive) slot.
TOKEN_ID=$(_deploy target/wasm32-unknown-unknown/release/votechain_token.wasm)
GOVERNANCE_ID=$(_deploy target/wasm32-unknown-unknown/release/votechain_governance.wasm)

# Health check the new target before shifting any traffic.
if ! health_check "$rpc_url" "$passphrase" "$TOKEN_ID" "$GOVERNANCE_ID" \
    "$HEALTH_CHECK_ATTEMPTS" "$HEALTH_CHECK_INTERVAL"; then
  echo "Error: health check failed for slot '$TARGET_SLOT'; keeping traffic on '$ACTIVE_SLOT'." >&2
  rollback "$ACTIVE_SLOT" "$SLOT_STATE_FILE"
  exit 1
fi

# Shift a canary slice of traffic to the new slot and verify it stays healthy.
echo "Shifting ${CANARY_PERCENT}% canary traffic to slot '$TARGET_SLOT'..."
switch_traffic "$ACTIVE_SLOT" "$TARGET_SLOT" "$CANARY_PERCENT" "$SLOT_STATE_FILE"

if ! health_check "$rpc_url" "$passphrase" "$TOKEN_ID" "$GOVERNANCE_ID" \
    "$HEALTH_CHECK_ATTEMPTS" "$HEALTH_CHECK_INTERVAL"; then
  echo "Error: canary health check failed; auto-reverting traffic to '$ACTIVE_SLOT'." >&2
  rollback "$ACTIVE_SLOT" "$SLOT_STATE_FILE"
  exit 1
fi

# Canary is healthy: complete the cut over to the new slot.
echo "Canary healthy; cutting over 100% of traffic to slot '$TARGET_SLOT'..."
switch_traffic "$ACTIVE_SLOT" "$TARGET_SLOT" 100 "$SLOT_STATE_FILE"

# Write (or overwrite) the env file — idempotent
cat > "$ENV_FILE" <<EOF
NETWORK=${NETWORK}
SLOT=${TARGET_SLOT}
TOKEN_CONTRACT_ID=${TOKEN_ID}
GOVERNANCE_CONTRACT_ID=${GOVERNANCE_ID}
EOF

echo "Contract IDs saved to $ENV_FILE"
echo "  SLOT=${TARGET_SLOT}"
echo "  TOKEN_CONTRACT_ID=${TOKEN_ID}"
echo "  GOVERNANCE_CONTRACT_ID=${GOVERNANCE_ID}"
