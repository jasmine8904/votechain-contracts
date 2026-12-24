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

//! Storage accessors for the governance contract.
//!
//! # Namespacing strategy
//!
//! All storage entries are keyed by variants of [`DataKey`].  Soroban
//! serialises the enum variant discriminant into the XDR key before any
//! payload, so every variant occupies a completely isolated key space.
//! Adding a new data type requires only a new enum variant — there is no
//! risk of collision with existing keys.
//!
//! Storage tiers in use:
//! - **Instance** – singleton config values (`Admin`, `VotingToken`,
//!   `ProposalCount`, `MinProposalBalance`, `ProposalCooldown`, `ContractState`,
//!   `RestrictAdminVote`, `Paused`, `Version`, `TimelockDuration`, `MinDuration`,
//!   `MaxDuration`, `PendingAdmin`, `AdminTransferExpiry`, `PreviousWasmHash`,
//!   `MaxActiveProposals`, `ActiveProposalsCount`, `MinQuorumBps`).
//!   Shares the contract instance TTL; cheap to access.
//! - **Persistent** – proposal data and per-voter records (`Proposal`,
//!   `HasVoted`, `ProposalExtended`, `VoteRecord`, `VoterSnapshot`,
//!   `LastProposal`, `Delegation`, `ProposalTemplate`, `VoteLock`,
//!   `ProposalBalanceCheckpoint`).
//!   Survives ledger expiry; must be bumped explicitly for long-lived entries.
//! - **Temporary** – not used by this contract.
//!
//! The authoritative per-key reference (tier, payload type, TTL behaviour and
//! the accessor functions that read/write each key) lives in
//! `docs/storage.md`.  Keep that table in sync with this module.
//!
//! ## Key-space isolation between related variants
//!
//! Several variants share the same payload shape `(u64, Address)` but are
//! distinct enum variants (`HasVoted`, `VoteRecord`, `VoterSnapshot`,
//! `VoteLock`).  Because the discriminant is part of the serialised key, these
//! can never collide even when called with identical arguments.
//!
//! ## SEC-011 flash-loan mitigation keys
//!
//! Live-balance voting is vulnerable to flash loans: an attacker can borrow a
//! large balance, vote, and repay within a single transaction.  The mitigation
//! implemented here is a **lock window**: a voter's balance must be held for at
//! least `VoteLockWindow` seconds before it counts toward a vote.
//!
//! - `DataKey::VoteLock(voter)` – persistent; timestamp at which the voter's
//!   current balance became "locked" (i.e. the last time their balance
//!   increased or was first observed).  A vote is only valid if
//!   `now - lock_ts >= lock_window`.
//! - `DataKey::VoteLockWindow` – instance; configured lock window in seconds
//!   (defaults to `DEFAULT_VOTE_LOCK_WINDOW`).
//! - `DataKey::ProposalBalanceCheckpoint(proposal_id)` – persistent; ledger
//!   timestamp at which the proposal's balance checkpoint was taken, used to
//!   reject votes cast from balances acquired after the checkpoint.

use crate::types::{ContractError, ContractState, DataKey, PendingMultisigAction, Proposal, ProposalTemplate, VoteRecord};
use soroban_sdk::{Address, Env, Vec};

// =============================================================================
// TTL Constants (Issue #43)
// =============================================================================
//
// Soroban persistent storage entries expire after ~30 days (~2,592,000 ledgers
// at ~1 ledger/second) if not bumped.  Long-lived proposals (up to 30-day voting
// windows) risk having their storage entries expire mid-vote.
//
// These constants match Stellar's ledger TTL settings:
//
//   LEDGER_PER_SECOND ≈ 1  →  1 ledger ≈ 1 second
//   PERSISTENT_ENTRY_EXPIRATION_BUMP ≈ the current Stellar network setting of
//   ~3,110,400 ledgers (≈ 36 days).
//
// We store durations in ledgers (≈ seconds):
//   MIN_TTL  — minimum number of ledgers the entry must still have remaining
//              before we skip the bump.  Set to 30 days so bumps only fire
//              when less than 30 days remain.
//   MAX_TTL  — target TTL to extend to.  Set to 36 days to match the Stellar
//              network persistent-entry bump amount.
//
// References:
//   https://developers.stellar.org/docs/learn/soroban/storage/state-expiration
//   CAP-0046: State Expiration
/// Minimum ledger TTL before a bump is applied (30 days in ledgers ≈ seconds).
pub const TTL_MIN_LEDGERS: u32 = 2_592_000;
/// Target TTL after a bump (36 days in ledgers ≈ seconds).
pub const TTL_MAX_LEDGERS: u32 = 3_110_400;

// =============================================================================
// Storage Strategy
// =============================================================================
//
// Soroban provides three storage tiers. Each key in this contract is assigned
// to the tier that best matches its access pattern and lifetime:
//
// INSTANCE storage  – contract-wide singleton values that share the contract's
//                     TTL. Reads are cheap because the entire instance bucket is
//                     loaded in one host-function call. Used for configuration
//                     that is set once and read on almost every invocation.
//
//   DataKey::Admin              – admin address (set at init, read on admin ops)
//   DataKey::VotingToken        – governance token address (read on every vote)
//   DataKey::ProposalCount      – monotonic proposal ID counter (SEC-007)
//   DataKey::MinProposalBalance – minimum token balance to create a proposal
//   DataKey::ProposalCooldown   – seconds between proposals per address
//   DataKey::ContractState      – lifecycle state (Uninitialized / Ready)
//   DataKey::RestrictAdminVote  – whether admin may vote on own proposals
//   DataKey::Paused             – contract pause flag
//   DataKey::Version            – semver tuple (major, minor, patch)
//   DataKey::TimelockDuration   – mandatory delay (seconds) before execution
//   DataKey::MinDuration        – minimum voting duration (seconds)
//   DataKey::MaxDuration        – maximum voting duration (seconds)
//   DataKey::PendingAdmin       – nominated admin awaiting acceptance
//   DataKey::AdminTransferExpiry– expiry timestamp for the pending nomination
//   DataKey::PreviousWasmHash   – previous WASM hash for rollback
//   DataKey::MaxActiveProposals – cap on simultaneously active proposals
//   DataKey::ActiveProposalsCount – current number of active proposals
//   DataKey::MinQuorumBps       – minimum quorum floor in basis points
//
// PERSISTENT storage – per-key TTL, survives ledger expiry independently.
//                      Used for data that must outlive any single ledger and
//                      is keyed by a variable (proposal ID, voter address, etc.).
//
//   DataKey::Proposal(id)                  – full proposal struct
//   DataKey::HasVoted(proposal_id, voter)  – deduplication flag per voter
//   DataKey::ProposalExtended(proposal_id) – one-shot voting-extension flag
//   DataKey::VoteRecord(proposal_id, voter)– immutable vote audit record
//   DataKey::VoterSnapshot(proposal_id, voter) – balance snapshot at vote time
//   DataKey::LastProposal(proposer)        – timestamp of proposer's last proposal
//   DataKey::Delegation(delegator)         – delegate address for a delegator
//   DataKey::ProposalTemplate(template_id) – reusable proposal template
//
// TEMPORARY storage  – short-lived, ledger-TTL-bound entries. Used for
//                      in-flight multisig admin actions (ADR-007) so that
//                      pending actions expire automatically if never approved.
//
//   DataKey::PendingAction(id)             – pending multisig admin action
// =============================================================================

/// Persists a proposal to contract storage, keyed by its ID.
///
/// Also bumps the persistent-storage TTL so the entry survives long voting periods
/// (up to 30 days) without expiring.  See `TTL_MIN_LEDGERS` / `TTL_MAX_LEDGERS`.
pub fn save_proposal(env: &Env, p: &Proposal) {
    let key = DataKey::Proposal(p.id);
    env.storage().persistent().set(&key, p);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_MIN_LEDGERS, TTL_MAX_LEDGERS);
}

/// Loads a proposal from storage by ID.
///
/// Bumps the persistent-storage TTL on every successful read so the entry is not
/// silently evicted while a proposal is still being voted on.
///
/// # Errors
/// - [`ContractError::ProposalNotFound`] if no proposal exists for `id`.
pub fn load_proposal(env: &Env, id: u64) -> Result<Proposal, ContractError> {
    let key = DataKey::Proposal(id);
    let proposal = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(ContractError::ProposalNotFound)?;
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_MIN_LEDGERS, TTL_MAX_LEDGERS);
    Ok(proposal)
}

/// Increments the proposal counter and returns the new ID.
///
/// SEC-007: The counter is the sole source of proposal IDs; no caller-supplied
/// ID is accepted.  The read-increment-write executes atomically within a
/// single Soroban transaction, so concurrent creation attempts (different
/// transactions in the same ledger) each observe a unique counter value.
///
/// # Errors
/// - [`ContractError::ProposalCountOverflow`] if the counter would exceed `u64::MAX`.
pub fn next_id(env: &Env) -> Result<u64, ContractError> {
    let current: u64 = env
        .storage()
        .instance()
        .get(&DataKey::ProposalCount)
        .unwrap_or(0);
    let n = current
        .checked_add(1)
        .ok_or(ContractError::ProposalCountOverflow)?;
    env.storage().instance().set(&DataKey::ProposalCount, &n);
    Ok(n)
}

/// Stores the admin address in instance storage.
pub fn set_admin(env: &Env, admin: &Address) {
    env.storage().instance().set(&DataKey::Admin, admin);
}

/// Returns `true` if the contract has been initialised (admin key exists).
pub fn is_initialized(env: &Env) -> bool {
    env.storage().instance().has(&DataKey::Admin)
}

/// Stores the contract lifecycle state in instance storage.
pub fn set_contract_state(env: &Env, state: &ContractState) {
    env.storage().instance().set(&DataKey::ContractState, state);
}

/// Returns the contract lifecycle state.
///
/// Defaults to [`ContractState::Uninitialized`] if the key has never been written
/// (i.e. before the very first `initialize` call).
pub fn get_contract_state(env: &Env) -> ContractState {
    env.storage()
        .instance()
        .get(&DataKey::ContractState)
        .unwrap_or(ContractState::Uninitialized)
}

/// Returns the stored admin address.
///
/// # Errors
/// - [`ContractError::AdminNotSet`] if the contract has not been initialised.
pub fn get_admin(env: &Env) -> Result<Address, ContractError> {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .ok_or(ContractError::AdminNotSet)
}

/// Stores the governance token address in instance storage.
pub fn set_voting_token(env: &Env, token: &Address) {
    env.storage().instance().set(&DataKey::VotingToken, token);
}

/// Returns the stored governance token address.
///
/// # Errors
/// - [`ContractError::VotingTokenNotSet`] if the contract has not been initialised.
pub fn get_voting_token(env: &Env) -> Result<Address, ContractError> {
    env.storage()
        .instance()
        .get(&DataKey::VotingToken)
        .ok_or(ContractError::VotingTokenNotSet)
}

/// Records that `voter` has voted on `proposal_id`.
///
/// Persistent tier, payload `bool`.  No explicit TTL bump is performed; the
/// entry inherits the default persistent-entry lifetime.
pub fn mark_voted(env: &Env, proposal_id: u64, voter: &Address) {
    env.storage()
        .persistent()
        .set(&DataKey::HasVoted(proposal_id, voter.clone()), &true);
}

/// Returns `true` if `voter` has already voted on `proposal_id`.
pub fn has_voted(env: &Env, proposal_id: u64, voter: &Address) -> bool {
    env.storage()
        .persistent()
        .get(&DataKey::HasVoted(proposal_id, voter.clone()))
        .unwrap_or(false)
}

/// Records that `proposal_id`'s voting period has been extended once via `extend_voting`.
///
/// Persistent tier, payload `bool`.  No explicit TTL bump is performed.
pub fn mark_extended(env: &Env, proposal_id: u64) {
    env.storage()
        .persistent()
        .set(&DataKey::ProposalExtended(proposal_id), &true);
}

/// Returns `true` if `proposal_id`'s voting period has already been extended once.
pub fn has_extended(env: &Env, proposal_id: u64) -> bool {
    env.storage()
        .persistent()
        .get(&DataKey::ProposalExtended(proposal_id))
        .unwrap_or(false)
}

/// Stores the vote record for `voter` on `proposal_id`.
///
/// Persistent tier, payload [`VoteRecord`].  No explicit TTL bump is performed.
pub fn save_vote_record(env: &Env, proposal_id: u64, voter: &Address, record: &VoteRecord) {
    env.storage()
        .persistent()
        .set(&DataKey::VoteRecord(proposal_id, voter.clone()), record);
}

/// Returns the vote record for `voter` on `proposal_id`, or `None` if not voted.
pub fn get_vote_record(env: &Env, proposal_id: u64, voter: &Address) -> Option<VoteRecord> {
    env.storage()
        .persistent()
        .get(&DataKey::VoteRecord(proposal_id, voter.clone()))
}

/// Stores the minimum token balance required to create a proposal.
///
/// Instance tier, payload `i128`.
pub fn set_min_proposal_balance(env: &Env, v: i128) {
    env.storage()
        .instance()
        .set(&DataKey::MinProposalBalance, &v);
}

pub fn get_min_proposal_balance(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::MinProposalBalance)
        .unwrap_or(0)
}

/// Stores the per-address cooldown (seconds) between proposal creations.
///
/// Instance tier, payload `u64`.
pub fn set_proposal_cooldown(env: &Env, v: u64) {
    env.storage().instance().set(&DataKey::ProposalCooldown, &v);
}

pub fn get_proposal_cooldown(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::ProposalCooldown)
        .unwrap_or(0)
}

/// Stores the timestamp of `proposer`'s most recent proposal.
///
/// Persistent tier, payload `u64`.  No explicit TTL bump is performed.
pub fn set_last_proposal(env: &Env, proposer: &Address, ts: u64) {
    env.storage()
        .persistent()
        .set(&DataKey::LastProposal(proposer.clone()), &ts);
}

pub fn get_last_proposal(env: &Env, proposer: &Address) -> u64 {
    env.storage()
        .persistent()
        .get(&DataKey::LastProposal(proposer.clone()))
        .unwrap_or(0)
}

/// Records the voter's token balance snapshot for a given proposal.
/// Called once per voter per proposal at the time of casting their vote.
///
/// Persistent tier, payload `i128`.  No explicit TTL bump is performed.
pub fn save_voter_snapshot(env: &Env, proposal_id: u64, voter: &Address, weight: i128) {
    env.storage()
        .persistent()
        .set(&DataKey::VoterSnapshot(proposal_id, voter.clone()), &weight);
}

/// Returns the stored vote-weight snapshot for a voter on a proposal.
/// Returns `None` if no snapshot has been recorded yet.
pub fn get_voter_snapshot(env: &Env, proposal_id: u64, voter: &Address) -> Option<i128> {
    env.storage()
        .persistent()
        .get(&DataKey::VoterSnapshot(proposal_id, voter.clone()))
}

/// Returns `true` if a vote-weight snapshot has already been recorded for
/// `voter` on `proposal_id`.
///
/// SEC-011: used to guarantee the snapshot is written exactly once per voter
/// per proposal, so a later balance change cannot overwrite the weight that
/// was used to cast the vote.
pub fn has_voter_snapshot(env: &Env, proposal_id: u64, voter: &Address) -> bool {
    env.storage()
        .persistent()
        .has(&DataKey::VoterSnapshot(proposal_id, voter.clone()))
}

// ---------------------------------------------------------------------------
// SEC-011 flash-loan mitigation: vote lock window and balance checkpoints
// ---------------------------------------------------------------------------

/// Default vote lock window in seconds (1 hour).
///
/// A voter's balance must be held for at least this long before it can be used
/// to vote, which blocks same-transaction flash-loan voting.
pub const DEFAULT_VOTE_LOCK_WINDOW: u64 = 3_600;

/// Stores the timestamp at which `voter`'s balance became locked.
///
/// SEC-011: the lock timestamp is recorded when the voter's balance is first
/// observed (or when it increases).  A vote is only accepted once the balance
/// has been held for at least the configured lock window.
pub fn set_vote_lock(env: &Env, voter: &Address, ts: u64) {
    let key = DataKey::VoteLock(voter.clone());
    env.storage().persistent().set(&key, &ts);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_MIN_LEDGERS, TTL_MAX_LEDGERS);
}

/// Returns the timestamp at which `voter`'s balance became locked, if any.
pub fn get_vote_lock(env: &Env, voter: &Address) -> Option<u64> {
    let key = DataKey::VoteLock(voter.clone());
    let ts = env.storage().persistent().get(&key);
    if ts.is_some() {
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_MIN_LEDGERS, TTL_MAX_LEDGERS);
    }
    ts
}

/// Removes the vote lock record for `voter`.
pub fn clear_vote_lock(env: &Env, voter: &Address) {
    env.storage()
        .persistent()
        .remove(&DataKey::VoteLock(voter.clone()));
}

/// Stores the configured vote lock window in seconds.
pub fn set_vote_lock_window(env: &Env, seconds: u64) {
    env.storage()
        .instance()
        .set(&DataKey::VoteLockWindow, &seconds);
}

/// Returns the configured vote lock window in seconds.
///
/// Defaults to [`DEFAULT_VOTE_LOCK_WINDOW`] if never set.
pub fn get_vote_lock_window(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::VoteLockWindow)
        .unwrap_or(DEFAULT_VOTE_LOCK_WINDOW)
}

/// Records the ledger timestamp at which the balance checkpoint for
/// `proposal_id` was taken.
///
/// SEC-011: balances acquired after this checkpoint cannot be used to vote on
/// the proposal, which prevents flash-loan voting against an already-open
/// proposal.
pub fn set_proposal_balance_checkpoint(env: &Env, proposal_id: u64, ts: u64) {
    let key = DataKey::ProposalBalanceCheckpoint(proposal_id);
    env.storage().persistent().set(&key, &ts);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_MIN_LEDGERS, TTL_MAX_LEDGERS);
}

/// Returns the balance checkpoint timestamp for `proposal_id`, if any.
pub fn get_proposal_balance_checkpoint(env: &Env, proposal_id: u64) -> Option<u64> {
    let key = DataKey::ProposalBalanceCheckpoint(proposal_id);
    let ts = env.storage().persistent().get(&key);
    if ts.is_some() {
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_MIN_LEDGERS, TTL_MAX_LEDGERS);
    }
    ts
}
/// Stores the contract version as a `(major, minor, patch)` tuple.
///
/// Instance tier, payload `(u32, u32, u32)`.
pub fn set_version(env: &Env, version: (u32, u32, u32)) {
    env.storage().instance().set(&DataKey::Version, &version);
}

/// Returns the stored contract version as a `(major, minor, patch)` tuple.
pub fn get_version(env: &Env) -> (u32, u32, u32) {
    env.storage()
        .instance()
        .get(&DataKey::Version)
        .unwrap_or((0, 0, 0))
}

/// Stores whether admin is restricted from voting on their own proposals.
///
/// Instance tier, payload `bool`.
pub fn set_restrict_admin_vote(env: &Env, v: bool) {
    env.storage()
        .instance()
        .set(&DataKey::RestrictAdminVote, &v);
}

/// Returns whether admin vote restriction is enabled. Defaults to `false`.
pub fn get_restrict_admin_vote(env: &Env) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::RestrictAdminVote)
        .unwrap_or(false)
}

/// Stores the mandatory delay (seconds) a passed proposal must wait before it can be executed.
///
/// Instance tier, payload `u64`.
pub fn set_timelock_duration(env: &Env, v: u64) {
    env.storage().instance().set(&DataKey::TimelockDuration, &v);
}

/// Returns the configured timelock duration in seconds. Defaults to 0 (no delay).
pub fn get_timelock_duration(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::TimelockDuration)
        .unwrap_or(0)
}

/// Sets the contract paused state.
///
/// Instance tier, payload `bool`.
pub fn set_paused(env: &Env, paused: bool) {
    env.storage().instance().set(&DataKey::Paused, &paused);
}

/// Returns `true` if the contract is currently paused.
pub fn is_paused(env: &Env) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::Paused)
        .unwrap_or(false)
}

/// Stores the minimum allowed voting duration (seconds).
///
/// Instance tier, payload `u64`.
pub fn set_min_duration(env: &Env, v: u64) {
    env.storage().instance().set(&DataKey::MinDuration, &v);
}

pub fn get_min_duration(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::MinDuration)
        .unwrap_or(60)
}

/// Stores the maximum allowed voting duration (seconds).
///
/// Instance tier, payload `u64`.
pub fn set_max_duration(env: &Env, v: u64) {
    env.storage().instance().set(&DataKey::MaxDuration, &v);
}

pub fn get_max_duration(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::MaxDuration)
        .unwrap_or(2_592_000)
}

/// Stores the pending admin address nominated for rotation.
///
/// Instance tier, payload `Address`.
pub fn set_pending_admin(env: &Env, addr: &Address) {
    env.storage().instance().set(&DataKey::PendingAdmin, addr);
}

/// Returns the pending admin address, if any.
pub fn get_pending_admin(env: &Env) -> Option<Address> {
    env.storage().instance().get(&DataKey::PendingAdmin)
}

/// Clears the pending admin nomination.
///
/// Removes both `DataKey::PendingAdmin` and `DataKey::AdminTransferExpiry`
/// from instance storage.
pub fn clear_pending_admin(env: &Env) {
    env.storage().instance().remove(&DataKey::PendingAdmin);
    env.storage()
        .instance()
        .remove(&DataKey::AdminTransferExpiry);
}

/// Stores the expiry timestamp for the pending admin nomination.
///
/// Instance tier, payload `u64`.
pub fn set_admin_transfer_expiry(env: &Env, ts: u64) {
    env.storage()
        .instance()
        .set(&DataKey::AdminTransferExpiry, &ts);
}

/// Returns the expiry timestamp for the pending admin nomination.
pub fn get_admin_transfer_expiry(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::AdminTransferExpiry)
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Delegation storage
// ---------------------------------------------------------------------------

/// Records that `delegator` has delegated their voting power to `delegate`.
///
/// Stored in persistent storage so that delegations survive ledger expiry
/// without needing to be re-submitted on every proposal.
///
/// Persistent tier, payload `Address`.  No explicit TTL bump is performed.
pub fn set_delegation(env: &Env, delegator: &Address, delegate: &Address) {
    env.storage()
        .persistent()
        .set(&DataKey::Delegation(delegator.clone()), delegate);
}

/// Returns the address to which `delegator` has delegated, or `None` if the
/// delegator has not delegated their voting power.
pub fn get_delegation(env: &Env, delegator: &Address) -> Option<Address> {
    env.storage()
        .persistent()
        .get(&DataKey::Delegation(delegator.clone()))
}

/// Removes the delegation record for `delegator`.
///
/// After this call `get_delegation(delegator)` returns `None` and the
/// delegator may vote directly again.
pub fn clear_delegation(env: &Env, delegator: &Address) {
    env.storage()
        .persistent()
        .remove(&DataKey::Delegation(delegator.clone()));
}

/// Stores the previous WASM hash for rollback purposes.
///
/// Instance tier, payload `BytesN<32>`.
pub fn set_previous_wasm_hash(env: &Env, hash: &soroban_sdk::BytesN<32>) {
    env.storage()
        .instance()
        .set(&DataKey::PreviousWasmHash, hash);
}

/// Returns the previous WASM hash, if any.
pub fn get_previous_wasm_hash(env: &Env) -> Option<soroban_sdk::BytesN<32>> {
    env.storage().instance().get(&DataKey::PreviousWasmHash)
}

// ---------------------------------------------------------------------------
// Active proposal cap and counter (#34 — TooManyActiveProposals)
// ---------------------------------------------------------------------------

const DEFAULT_MAX_ACTIVE_PROPOSALS: u64 = 50;

/// Stores the global cap on simultaneously active proposals.
///
/// Instance tier, payload `u64`.
pub fn set_max_active_proposals(env: &Env, cap: u64) {
    env.storage()
        .instance()
        .set(&DataKey::MaxActiveProposals, &cap);
}

/// Returns the global cap on simultaneously active proposals.
/// Defaults to 50 if not explicitly configured.
pub fn get_max_active_proposals(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::MaxActiveProposals)
        .unwrap_or(DEFAULT_MAX_ACTIVE_PROPOSALS)
}

/// Returns the current count of active proposals.
pub fn count_active_proposals(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::ActiveProposalsCount)
        .unwrap_or(0)
}

/// Increments the active-proposal counter by one.
///
/// Instance tier, payload `u64` (`DataKey::ActiveProposalsCount`).
pub fn increment_active_proposals(env: &Env) {
    let current = count_active_proposals(env);
    env.storage()
        .instance()
        .set(&DataKey::ActiveProposalsCount, &(current + 1));
}

/// Decrements the active-proposal counter by one (saturating at zero).
///
/// Instance tier, payload `u64` (`DataKey::ActiveProposalsCount`).
pub fn decrement_active_proposals(env: &Env) {
    let current = count_active_proposals(env);
    env.storage()
        .instance()
        .set(&DataKey::ActiveProposalsCount, &current.saturating_sub(1));
}

// ---------------------------------------------------------------------------
// Proposal template storage (issue #324)
// ---------------------------------------------------------------------------

/// Maximum byte length of a template ID string.
pub const MAX_TEMPLATE_ID_LEN: u32 = 64;

/// Stores a proposal template in persistent storage, keyed by its template ID.
///
/// Persistent tier, payload [`ProposalTemplate`].  Also bumps the
/// persistent-storage TTL to `TTL_MAX_LEDGERS` when less than `TTL_MIN_LEDGERS`
/// remain, so the entry survives long-term without expiring.
pub fn save_template(env: &Env, template: &ProposalTemplate) {
    let key = DataKey::ProposalTemplate(template.template_id.clone());
    env.storage().persistent().set(&key, template);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_MIN_LEDGERS, TTL_MAX_LEDGERS);
}

/// Loads a proposal template from storage by its string ID.
///
/// Bumps the persistent-storage TTL on every successful read.
///
/// # Errors
/// - [`ContractError::TemplateNotFound`] if no template exists for `template_id`.
pub fn load_template(env: &Env, template_id: &String) -> Result<ProposalTemplate, ContractError> {
    let key = DataKey::ProposalTemplate(template_id.clone());
    let template = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(ContractError::TemplateNotFound)?;
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_MIN_LEDGERS, TTL_MAX_LEDGERS);
    Ok(template)
}

/// Returns `true` if a template with the given ID already exists.
pub fn has_template(env: &Env, template_id: &String) -> bool {
    env.storage()
        .persistent()
        .has(&DataKey::ProposalTemplate(template_id.clone()))
}

/// Removes a proposal template from storage. Returns `true` if a template
/// was deleted, `false` if no template existed for the given ID.
pub fn remove_template(env: &Env, template_id: &String) -> bool {
    let key = DataKey::ProposalTemplate(template_id.clone());
    let existed = env.storage().persistent().has(&key);
    if existed {
        env.storage().persistent().remove(&key);
    }
    existed
}

/// Stores the minimum quorum floor (in basis points) in instance storage.
/// `10` BPS = 0.1 % of total supply.
///
/// Instance tier, payload `u32`.
pub fn set_min_quorum_bps(env: &Env, bps: u32) {
    env.storage().instance().set(&DataKey::MinQuorumBps, &bps);
}

/// Returns the stored minimum quorum BPS floor.
/// Defaults to `10` (0.1 % of supply) if never set.
pub fn get_min_quorum_bps(env: &Env) -> u32 {
    env.storage()
        .instance()
        .get(&DataKey::MinQuorumBps)
        .unwrap_or(10)
}

// ---------------------------------------------------------------------------
// Multisig admin storage (ADR-007, issue #642)
// ---------------------------------------------------------------------------
//
// Admin actions are gated behind an M-of-N multisig.  The signer set and the
// threshold are singleton configuration values and therefore live in instance
// storage.  In-flight actions (partially signed) are stored in temporary
// storage so they expire automatically with the ledger TTL if never approved,
// preventing stale actions from lingering indefinitely.

/// Stores the multisig admin signer set in instance storage.
pub fn set_multisig_admins(env: &Env, admins: &Vec<Address>) {
    env.storage()
        .instance()
        .set(&DataKey::MultisigAdmins, admins);
}

/// Returns the configured multisig admin signer set.
///
/// Returns an empty vector if no signer set has been configured.
pub fn get_multisig_admins(env: &Env) -> Vec<Address> {
    env.storage()
        .instance()
        .get(&DataKey::MultisigAdmins)
        .unwrap_or_else(|| Vec::new(env))
}

/// Stores the multisig approval threshold (M in M-of-N) in instance storage.
pub fn set_multisig_threshold(env: &Env, threshold: u32) {
    env.storage()
        .instance()
        .set(&DataKey::MultisigThreshold, &threshold);
}

/// Returns the configured multisig approval threshold.
///
/// Defaults to `0` if never set (meaning no threshold has been configured).
pub fn get_multisig_threshold(env: &Env) -> u32 {
    env.storage()
        .instance()
        .get(&DataKey::MultisigThreshold)
        .unwrap_or(0)
}

/// Enables or disables multisig enforcement for admin actions.
pub fn set_multisig_enabled(env: &Env, enabled: bool) {
    env.storage()
        .instance()
        .set(&DataKey::MultisigEnabled, &enabled);
}

/// Returns `true` if multisig enforcement is enabled for admin actions.
///
/// Defaults to `false` so that contracts initialised before ADR-007 keep
/// their existing single-admin behaviour until explicitly migrated.
pub fn is_multisig_enabled(env: &Env) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::MultisigEnabled)
        .unwrap_or(false)
}

/// Returns `true` if `addr` is a member of the configured multisig signer set.
pub fn is_multisig_admin(env: &Env, addr: &Address) -> bool {
    let admins = get_multisig_admins(env);
    admins.iter().any(|a| a == *addr)
}

/// Returns the number of configured multisig signers.
pub fn multisig_admin_count(env: &Env) -> u32 {
    get_multisig_admins(env).len()
}

/// Stores a pending multisig action in temporary storage, keyed by its ID.
///
/// Temporary storage is used so that unapproved actions expire with the
/// ledger TTL and cannot be replayed long after they were proposed.
pub fn set_pending_action(env: &Env, action_id: u64, action: &PendingMultisigAction) {
    let key = DataKey::PendingAction(action_id);
    env.storage().temporary().set(&key, action);
    env.storage()
        .temporary()
        .extend_ttl(&key, TTL_MIN_LEDGERS, TTL_MAX_LEDGERS);
}

/// Loads a pending multisig action by ID, or `None` if it does not exist
/// (never created, already executed, or expired).
pub fn get_pending_action(env: &Env, action_id: u64) -> Option<PendingMultisigAction> {
    let key = DataKey::PendingAction(action_id);
    let action: Option<PendingMultisigAction> = env.storage().temporary().get(&key);
    if action.is_some() {
        env.storage()
            .temporary()
            .extend_ttl(&key, TTL_MIN_LEDGERS, TTL_MAX_LEDGERS);
    }
    action
}

/// Removes a pending multisig action from temporary storage.
pub fn clear_pending_action(env: &Env, action_id: u64) {
    env.storage()
        .temporary()
        .remove(&DataKey::PendingAction(action_id));
}

/// Returns `true` if a pending multisig action with the given ID exists.
pub fn has_pending_action(env: &Env, action_id: u64) -> bool {
    env.storage()
        .temporary()
        .has(&DataKey::PendingAction(action_id))
}

/// Allocates and returns the next pending-action ID.
///
/// The counter is stored in instance storage and is monotonic, so action IDs
/// are never reused even after an action is executed or expires.
///
/// # Errors
/// - [`ContractError::ProposalCountOverflow`] if the counter would exceed `u64::MAX`.
pub fn next_pending_action_id(env: &Env) -> Result<u64, ContractError> {
    let current: u64 = env
        .storage()
        .instance()
        .get(&DataKey::PendingActionCount)
        .unwrap_or(0);
    let n = current
        .checked_add(1)
        .ok_or(ContractError::ProposalCountOverflow)?;
    env.storage()
        .instance()
        .set(&DataKey::PendingActionCount, &n);
    Ok(n)
}