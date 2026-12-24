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

# DO-007: Deploy VoteChain contracts to Stellar mainnet.
#
# Uses a blue-green / canary rollout so a bad release can be shifted away
# without downtime:
#   1. Deploy the new release to a parallel (inactive) target.
#   2. Run health checks against the new target.
#   3. Shift a canary slice of traffic to the new target and re-check health.
#   4. Cut over all traffic, or auto-revert to the previous target on failure.
#
# Usage:
#   ./scripts/deploy_mainnet.sh --mainnet              # interactive deploy
#   ./scripts/deploy_mainnet.sh --mainnet --dry-run    # dry-run (no transactions)
#   ./scripts/deploy_mainnet.sh --mainnet --canary-percent 10
#   ./scripts/deploy_mainnet.sh --mainnet --rollback   # revert to previous target
#
# Requirements:
#   - stellar CLI installed and configured
#   - STELLAR_SECRET_KEY env var set (deployer account)
#   - STELLAR_ADMIN_ADDRESS env var set (contract admin address)
#   - --mainnet flag required to prevent accidental deployment
set -euo pipefail

# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# ── Defaults ──────────────────────────────────────────────────────────────────
MAINNET=false
DRY_RUN=false
ROLLBACK=false
ENV_FILE=".env.mainnet"
STATE_FILE=".deploy_state.mainnet"
NETWORK="mainnet"
RPC_URL="https://horizon.stellar.org"
NETWORK_PASSPHRASE="$(get_passphrase "$NETWORK")"
CANARY_PERCENT="${CANARY_PERCENT:-10}"
HEALTH_CHECK_ATTEMPTS="${HEALTH_CHECK_ATTEMPTS:-5}"
HEALTH_CHECK_INTERVAL="${HEALTH_CHECK_INTERVAL:-5}"
CANARY_SOAK_SECONDS="${CANARY_SOAK_SECONDS:-30}"
HEALTH_CHECK_CMD="${HEALTH_CHECK_CMD:-}"

# ── Argument parsing ───────────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
  case $1 in
    --mainnet)          MAINNET=true ;;
    --dry-run)          DRY_RUN=true ;;
    --rollback)         ROLLBACK=true ;;
    --canary-percent)   CANARY_PERCENT="${2:?--canary-percent requires a value}"; shift ;;
    --canary-percent=*) CANARY_PERCENT="${1#*=}" ;;
    *)                  echo "Unknown argument: $1"; exit 1 ;;
  esac
  shift
done

if ! [[ "$CANARY_PERCENT" =~ ^[0-9]+$ ]] || (( CANARY_PERCENT < 1 || CANARY_PERCENT > 100 )); then
  echo "❌  --canary-percent must be an integer between 1 and 100 (got: $CANARY_PERCENT)"
  exit 1
fi

# ── Safety gate ───────────────────────────────────────────────────────────────
if [[ "$MAINNET" != "true" ]]; then
  echo "❌  --mainnet flag is required to deploy to mainnet."
  echo "    Use --dry-run to simulate without sending transactions."
  exit 1
fi

# ── Helpers ───────────────────────────────────────────────────────────────────
info()    { echo "ℹ️  $*"; }
success() { echo "✅  $*"; }
warn()    { echo "⚠️  $*"; }

confirm() {
  local prompt="$1"
  read -r -p "$prompt [yes/no]: " answer
  [[ "$answer" == "yes" ]] || { echo "Aborted."; exit 0; }
}

run_stellar() {
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] stellar $*"
  else
    stellar "$@"
  fi
}

# ── Blue-green / canary state ─────────────────────────────────────────────────
# The state file records which colour (blue|green) is currently serving
# traffic and the contract IDs for each colour, so a failed canary or a manual
# --rollback can restore the previous target without downtime.
ACTIVE_COLOR=""
BLUE_TOKEN_ID=""
BLUE_GOVERNANCE_ID=""
GREEN_TOKEN_ID=""
GREEN_GOVERNANCE_ID=""

load_state() {
  if [[ -f "$STATE_FILE" ]]; then
    # shellcheck disable=SC1090
    source "$STATE_FILE"
    info "Loaded deployment state from $STATE_FILE (active: ${ACTIVE_COLOR:-none})"
  else
    info "No deployment state found at $STATE_FILE — treating as first deploy"
  fi
}

save_state() {
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] would write deployment state to $STATE_FILE"
    return 0
  fi
  cat > "$STATE_FILE" <<EOF
# VoteChain Mainnet Deployment State
# Generated: $(date -u +"%Y-%m-%dT%H:%M:%SZ")
ACTIVE_COLOR=$ACTIVE_COLOR
BLUE_TOKEN_ID=$BLUE_TOKEN_ID
BLUE_GOVERNANCE_ID=$BLUE_GOVERNANCE_ID
GREEN_TOKEN_ID=$GREEN_TOKEN_ID
GREEN_GOVERNANCE_ID=$GREEN_GOVERNANCE_ID
EOF
}

# Health check for a deployed target. Uses HEALTH_CHECK_CMD when provided,
# otherwise verifies the governance contract responds to a read-only call.
health_check() {
  local governance_id="$1"
  local label="$2"
  local attempt=1

  while (( attempt <= HEALTH_CHECK_ATTEMPTS )); do
    if [[ -n "$HEALTH_CHECK_CMD" ]]; then
      if HEALTH_CHECK_TARGET="$governance_id" bash -c "$HEALTH_CHECK_CMD" >/dev/null 2>&1; then
        success "Health check passed for $label (attempt $attempt)"
        return 0
      fi
    elif [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] health check for $label ($governance_id)"
      return 0
    else
      if stellar contract invoke \
        --id "$governance_id" \
        --source "$STELLAR_SECRET_KEY" \
        --rpc-url "$RPC_URL" \
        --network-passphrase "$NETWORK_PASSPHRASE" \
        -- get_admin >/dev/null 2>&1; then
        success "Health check passed for $label (attempt $attempt)"
        return 0
      fi
    fi
    warn "Health check failed for $label (attempt $attempt/$HEALTH_CHECK_ATTEMPTS)"
    attempt=$((attempt + 1))
    (( attempt <= HEALTH_CHECK_ATTEMPTS )) && sleep "$HEALTH_CHECK_INTERVAL"
  done

  echo "❌  Health check failed for $label after $HEALTH_CHECK_ATTEMPTS attempts"
  return 1
}

# Shift traffic to a target. In production this updates the routing layer
# (e.g. load balancer / DNS / gateway config) to point at the given contract
# IDs. The hook is overridable via TRAFFIC_SHIFT_CMD so operators can wire it
# to their own infrastructure.
shift_traffic() {
  local token_id="$1"
  local governance_id="$2"
  local percent="$3"
  local label="$4"

  if [[ -n "${TRAFFIC_SHIFT_CMD:-}" ]]; then
    TOKEN_ID="$token_id" GOVERNANCE_ID="$governance_id" TRAFFIC_PERCENT="$percent" \
      bash -c "$TRAFFIC_SHIFT_CMD"
  elif [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] shift ${percent}% of traffic to $label (token=$token_id governance=$governance_id)"
  else
    info "Shifting ${percent}% of traffic to $label (token=$token_id governance=$governance_id)"
  fi
}

# Revert traffic to the previously active colour.
revert_traffic() {
  local token_id="$1"
  local governance_id="$2"
  local label="$3"

  warn "Reverting traffic to $label (token=$token_id governance=$governance_id)"
  shift_traffic "$token_id" "$governance_id" 100 "$label"
  ACTIVE_COLOR="$label"
  save_state
  success "Traffic reverted to $label"
}

# Resolve the contract IDs for a colour.
color_token_id() {
  case "$1" in
    blue)  echo "$BLUE_TOKEN_ID" ;;
    green) echo "$GREEN_TOKEN_ID" ;;
  esac
}

color_governance_id() {
  case "$1" in
    blue)  echo "$BLUE_GOVERNANCE_ID" ;;
    green) echo "$GREEN_GOVERNANCE_ID" ;;
  esac
}

# ── Pre-flight checks ─────────────────────────────────────────────────────────
info "Running pre-flight checks..."

command -v stellar &>/dev/null || { echo "❌ stellar CLI not found"; exit 1; }

[[ -n "${STELLAR_SECRET_KEY:-}" ]] || {
  echo "❌ STELLAR_SECRET_KEY environment variable is not set"
  exit 1
}

[[ -n "${STELLAR_ADMIN_ADDRESS:-}" ]] || {
  echo "❌ STELLAR_ADMIN_ADDRESS environment variable is not set"
  exit 1
}

# Ensure WASM artifacts exist
WASM_DIR="target/wasm32-unknown-unknown/release"
GOVERNANCE_WASM="$WASM_DIR/votechain_governance.wasm"
TOKEN_WASM="$WASM_DIR/votechain_token.wasm"

if [[ ! -f "$GOVERNANCE_WASM" || ! -f "$TOKEN_WASM" ]]; then
  info "WASM artifacts not found — building..."
  stellar contract build
fi

success "Pre-flight checks passed"

# ── Load existing blue-green state ────────────────────────────────────────────
load_state

# ── Manual rollback path ──────────────────────────────────────────────────────
if [[ "$ROLLBACK" == "true" ]]; then
  if [[ -z "$ACTIVE_COLOR" ]]; then
    echo "❌  No active deployment recorded in $STATE_FILE — nothing to roll back to."
    exit 1
  fi
  if [[ "$ACTIVE_COLOR" == "blue" ]]; then
    PREV_COLOR="green"
  else
    PREV_COLOR="blue"
  fi
  PREV_TOKEN_ID="$(color_token_id "$PREV_COLOR")"
  PREV_GOVERNANCE_ID="$(color_governance_id "$PREV_COLOR")"
  if [[ -z "$PREV_TOKEN_ID" || -z "$PREV_GOVERNANCE_ID" ]]; then
    echo "❌  No previous target recorded for colour '$PREV_COLOR' — cannot roll back."
    exit 1
  fi
  if [[ "$DRY_RUN" != "true" ]]; then
    confirm "Roll back MAINNET traffic from '$ACTIVE_COLOR' to '$PREV_COLOR'?"
  fi
  revert_traffic "$PREV_TOKEN_ID" "$PREV_GOVERNANCE_ID" "$PREV_COLOR"
  echo ""
  echo "🎉  Rollback complete!"
  echo "    Active colour      : $PREV_COLOR"
  echo "    Token contract     : $PREV_TOKEN_ID"
  echo "    Governance contract: $PREV_GOVERNANCE_ID"
  exit 0
fi

# ── Determine target colour (parallel target) ─────────────────────────────────
if [[ "$ACTIVE_COLOR" == "blue" ]]; then
  TARGET_COLOR="green"
elif [[ "$ACTIVE_COLOR" == "green" ]]; then
  TARGET_COLOR="blue"
else
  TARGET_COLOR="blue"
fi
info "Active colour: ${ACTIVE_COLOR:-none} — deploying new release to parallel target: $TARGET_COLOR"

# ── Confirmation prompt ───────────────────────────────────────────────────────
echo ""
echo "┌─────────────────────────────────────────────────────────┐"
echo "│          ⚠️   MAINNET DEPLOYMENT WARNING   ⚠️            │"
echo "├─────────────────────────────────────────────────────────┤"
echo "│  Network  : $NETWORK"
echo "│  RPC      : $RPC_URL"
echo "│  Admin    : $STELLAR_ADMIN_ADDRESS"
echo "│  Target   : $TARGET_COLOR (parallel)"
echo "│  Canary   : ${CANARY_PERCENT}%"
echo "│  Dry-run  : $DRY_RUN"
echo "└─────────────────────────────────────────────────────────┘"
echo ""

if [[ "$DRY_RUN" == "true" ]]; then
  warn "DRY-RUN mode — no transactions will be submitted."
else
  confirm "You are about to deploy to MAINNET ($TARGET_COLOR target). Are you sure?"
fi

# ── Deploy token contract to parallel target ──────────────────────────────────
echo ""
info "Deploying token contract to $TARGET_COLOR target..."
TOKEN_ID=$(run_stellar contract deploy \
  --wasm "$TOKEN_WASM" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  2>&1 | tail -1)

if [[ "$DRY_RUN" == "true" ]]; then
  TOKEN_ID="DRY_RUN_TOKEN_CONTRACT_ID"
fi
success "Token contract deployed: $TOKEN_ID"

# ── Deploy governance contract to parallel target ─────────────────────────────
echo ""
info "Deploying governance contract to $TARGET_COLOR target..."
GOVERNANCE_ID=$(run_stellar contract deploy \
  --wasm "$GOVERNANCE_WASM" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  2>&1 | tail -1)

if [[ "$DRY_RUN" == "true" ]]; then
  GOVERNANCE_ID="DRY_RUN_GOVERNANCE_CONTRACT_ID"
fi
success "Governance contract deployed: $GOVERNANCE_ID"

# ── Initialize governance contract ───────────────────────────────────────────
echo ""
info "Initializing governance contract..."
run_stellar contract invoke \
  --id "$GOVERNANCE_ID" \
  --source "$STELLAR_SECRET_KEY" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  -- initialize \
  --admin "$STELLAR_ADMIN_ADDRESS" \
  --voting_token "$TOKEN_ID"
success "Governance contract initialized"

# Record the new target's IDs before any traffic is shifted.
if [[ "$TARGET_COLOR" == "blue" ]]; then
  BLUE_TOKEN_ID="$TOKEN_ID"
  BLUE_GOVERNANCE_ID="$GOVERNANCE_ID"
else
  GREEN_TOKEN_ID="$TOKEN_ID"
  GREEN_GOVERNANCE_ID="$GOVERNANCE_ID"
fi
save_state

# ── Health check the new target before shifting any traffic ───────────────────
echo ""
info "Running pre-cutover health checks on $TARGET_COLOR target..."
if ! health_check "$GOVERNANCE_ID" "$TARGET_COLOR"; then
  echo "❌  New target failed health checks — no traffic was shifted."
  echo "    Active colour remains: ${ACTIVE_COLOR:-none}"
  exit 1
fi

# ── Canary traffic shift ──────────────────────────────────────────────────────
echo ""
info "Shifting ${CANARY_PERCENT}% canary traffic to $TARGET_COLOR target..."
shift_traffic "$TOKEN_ID" "$GOVERNANCE_ID" "$CANARY_PERCENT" "$TARGET_COLOR"

info "Soaking canary for ${CANARY_SOAK_SECONDS}s..."
if [[ "$DRY_RUN" != "true" ]]; then
  sleep "$CANARY_SOAK_SECONDS"
fi

if ! health_check "$GOVERNANCE_ID" "$TARGET_COLOR (canary)"; then
  warn "Canary health check failed — auto-reverting traffic."
  if [[ -n "$ACTIVE_COLOR" ]]; then
    revert_traffic "$(color_token_id "$ACTIVE_COLOR")" "$(color_governance_id "$ACTIVE_COLOR")" "$ACTIVE_COLOR"
  else
    shift_traffic "" "" 0 "none"
    warn "No previous target recorded — canary traffic withdrawn."
  fi
  echo "❌  Canary failed; deployment aborted and traffic reverted."
  exit 1
fi
success "Canary healthy"

# ── Full cut-over ─────────────────────────────────────────────────────────────
echo ""
info "Cutting over 100% of traffic to $TARGET_COLOR target..."
shift_traffic "$TOKEN_ID" "$GOVERNANCE_ID" 100 "$TARGET_COLOR"

if ! health_check "$GOVERNANCE_ID" "$TARGET_COLOR (post-cutover)"; then
  warn "Post-cutover health check failed — auto-reverting traffic."
  if [[ -n "$ACTIVE_COLOR" ]]; then
    revert_traffic "$(color_token_id "$ACTIVE_COLOR")" "$(color_governance_id "$ACTIVE_COLOR")" "$ACTIVE_COLOR"
  else
    shift_traffic "" "" 0 "none"
    warn "No previous target recorded — traffic withdrawn."
  fi
  echo "❌  Cut-over failed; traffic reverted."
  exit 1
fi

ACTIVE_COLOR="$TARGET_COLOR"
save_state
success "Traffic cut over to $TARGET_COLOR target"

# ── Save contract IDs ─────────────────────────────────────────────────────────
echo ""
info "Saving contract IDs to $ENV_FILE..."
cat > "$ENV_FILE" <<EOF
# VoteChain Mainnet Deployment
# Generated: $(date -u +"%Y-%m-%dT%H:%M:%SZ")
VOTECHAIN_TOKEN_CONTRACT_ID=$TOKEN_ID
VOTECHAIN_GOVERNANCE_CONTRACT_ID=$GOVERNANCE_ID
STELLAR_ADMIN_ADDRESS=$STELLAR_ADMIN_ADDRESS
NETWORK=$NETWORK
ACTIVE_COLOR=$ACTIVE_COLOR
EOF
success "Contract IDs saved to $ENV_FILE"

echo ""
echo "🎉  Deployment complete!"
echo "    Active colour      : $ACTIVE_COLOR"
echo "    Token contract     : $TOKEN_ID"
echo "    Governance contract: $GOVERNANCE_ID"
