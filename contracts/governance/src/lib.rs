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

#![no_std]

mod events;
pub(crate) mod storage;
mod types;

// Kani formal-verification harnesses for the proposal lifecycle state machine.
// Compiled only under `cargo kani`, which sets `--cfg kani`.
#[cfg(kani)]
mod lifecycle_model;

#[cfg(test)]
mod prop_tests;
#[cfg(test)]
mod test;
#[cfg(test)]
mod test_already_voted_regression;
#[cfg(test)]
mod test_concurrency;
#[cfg(test)]
mod test_delegation;
#[cfg(test)]
mod test_duration_limits;
#[cfg(test)]
mod test_event_snapshots;
#[cfg(test)]
mod test_factories;
#[cfg(test)]
pub mod test_helpers;
#[cfg(test)]
mod test_migration;
#[cfg(test)]
mod test_string_boundaries;

use soroban_sdk::{contract, contractclient, contractimpl, token, Address, BytesN, Env, String, Vec};
use types::{ConfigKey, ContractConfig, ContractError, ContractState, ProposalState, ProposalType, Proposal, ProposalTemplate, TemplateProposalParams, Vote, VoteRecord};
use storage::{
    clear_delegation, clear_pending_admin, count_active_proposals, decrement_active_proposals,
    get_admin, get_admin_transfer_expiry, get_contract_state, get_delegation, get_last_proposal,
    get_max_active_proposals, get_max_duration, get_min_duration, get_min_proposal_balance,
    get_min_quorum_bps, get_pending_admin, get_previous_wasm_hash, get_proposal_cooldown,
    get_restrict_admin_vote, get_timelock_duration, get_version, get_vote_record,
    get_voter_snapshot, get_voting_token, has_extended, has_voted, has_template,
    increment_active_proposals, is_initialized, is_paused, load_proposal, load_template,
    mark_extended, mark_voted, next_id, remove_template, save_proposal, save_template,
    save_vote_record, save_voter_snapshot, set_admin, set_admin_transfer_expiry,
    set_contract_state, set_delegation, set_last_proposal, set_max_active_proposals,
    set_max_duration, set_min_duration, set_min_proposal_balance, set_min_quorum_bps,
    set_paused, set_pending_admin, set_previous_wasm_hash, set_proposal_cooldown,
    set_restrict_admin_vote, set_timelock_duration, set_version, set_voting_token,
    clear_pending_pause, get_pause_timelock, get_pending_pause, set_pause_timelock,
    set_pending_pause,
};

// ---------------------------------------------------------------------------
// Proposal creation limits — SOURCE OF TRUTH for the frontend (#683 / #326).
//
// The frontend `CreateProposalForm` mirrors these values in its client-side
// validation. Any change here MUST be reflected in the frontend constants
// (see `frontend/src/constants/proposalLimits.ts` or equivalent) so users get
// immediate feedback instead of a failed transaction.
//
//   - title:       1..=MAX_TITLE_LEN bytes, printable UTF-8 only (no C0/DEL)
//   - description: 1..=MAX_DESC_LEN bytes, printable UTF-8 only (no C0/DEL)
//   - quorum:      > 0 and <= total token supply at creation time
//   - duration:    > 0 and within [min_duration, max_duration] from `get_config`
// ---------------------------------------------------------------------------
const MAX_TITLE_LEN: u32 = 128;
const MAX_DESC_LEN: u32 = 1024;
// Maximum number of voters allowed in a single get_votes batch call.
const MAX_BATCH_VOTERS: u32 = 50;
// Maximum byte length of an optional off-chain comment hash (e.g. IPFS CID)
// attached to a vote via `cast_vote`. See issue #103.
const MAX_COMMENT_HASH_LEN: u32 = 64;
/// Default minimum quorum floor in basis points (10 BPS = 0.1% of total supply).
/// Prevents governance capture via trivially small quorum values.
/// Configurable at `initialize` via `min_quorum_bps`; this is the default
/// when no value is supplied (i.e. when `min_quorum_bps == 0`).
pub const MIN_QUORUM_BPS: u32 = 10;
/// Maximum timelock duration in seconds (30 days). Mirrored by the frontend
/// when validating timelock-related inputs.
pub const MAX_TIMELOCK_DURATION: u64 = 2_592_000;

fn quorum_is_met(total_votes: i128, quorum: i128, votes_yes: i128, votes_no: i128) -> bool {
    total_votes >= quorum && votes_yes > votes_no
}

/// Minimum admin transfer window in seconds (5 minutes).
///
/// Stellar ledger timestamps can drift by up to ±12 seconds.  An acceptance
/// window shorter than this constant could expire unexpectedly due to clock
/// skew.  Enforced by [`GovernanceContract::propose_admin_transfer`].
const MIN_TRANSFER_WINDOW: u64 = 300;

/// Default delay (in seconds) between announcing an emergency pause and being
/// able to enact it.  Used when no explicit pause timelock has been configured.
/// 1 hour gives token holders and indexers time to react to a compromised
/// admin key before governance is halted.
pub const DEFAULT_PAUSE_TIMELOCK: u64 = 3_600;

// SEC-004: Stellar null/zero address used as the sentinel for invalid inputs.
const ZERO_ADDRESS: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

// SEC-003: Maximum buffer size for byte-level string validation (matches MAX_DESC_LEN).
const MAX_VALIDATE_BUF: usize = 1024;

// ADR-007: Multisig admin bounds.
/// Maximum number of signers allowed in a multisig admin set.
const MAX_MULTISIG_SIGNERS: u32 = 10;
/// Default lifetime of a pending multisig action (24 hours) when `expiry_secs == 0`.
const DEFAULT_MULTISIG_ACTION_EXPIRY: u64 = 86_400;

/// ADR-007: Admin actions that can be proposed and executed through the
/// multisig approval flow.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MultisigAction {
    /// Pause the contract.
    Pause,
    /// Unpause the contract.
    Unpause,
    /// Execute a passed proposal.
    Execute(u64),
    /// Cancel an active proposal.
    Cancel(u64),
    /// Update the quorum of an active proposal.
    UpdateQuorum(u64, i128),
    /// Propose a two-step admin transfer to the given address.
    ProposeAdminTransfer(Address, u64),
    /// Accept a pending admin transfer (executed by the multisig itself).
    AcceptAdminTransfer,
}

/// ADR-007: A pending multisig action awaiting approvals.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MultisigActionRecord {
    pub id: u64,
    pub action: MultisigAction,
    pub proposer: Address,
    pub approvals: Vec<Address>,
    pub created_at: u64,
    pub expires_at: u64,
    pub executed: bool,
}

/// SEC-003: Validates that a Soroban `String` contains only printable UTF-8 bytes.
///
/// Rejects any byte that is a C0 control character (< 0x20), a null byte (0x00),
/// or the DEL character (0x7F). This prevents injection of control sequences that
/// could corrupt off-chain indexers or log parsers.
///
/// # Errors
/// Returns `err` if any byte in `s` fails the printable-ASCII check.
fn validate_string(s: &String, err: ContractError) -> Result<(), ContractError> {
    let len = s.len() as usize;
    // Stack buffer — len is already bounded by the caller's length check.
    let mut buf = [0u8; MAX_VALIDATE_BUF];
    s.copy_into_slice(&mut buf[..len]);
    for &b in &buf[..len] {
        if b < 0x20 || b == 0x7F {
            return Err(err);
        }
    }
    Ok(())
}

// SEC-004: Rejects the Stellar zero/default address on any address parameter.
fn require_non_zero_address(env: &Env, addr: &Address) -> Result<(), ContractError> {
    if *addr == Address::from_str(env, ZERO_ADDRESS) {
        return Err(ContractError::InvalidAddress);
    }
    Ok(())
}

/// Minimal client for querying the governance token's total supply.
#[contractclient(name = "TokenSupplyClient")]
pub trait TokenSupplyInterface {
    fn total_supply(env: Env) -> i128;
}

#[contract]
pub struct GovernanceContract;

#[contractimpl]
impl GovernanceContract {
    /// Initialises the governance contract with an admin and a voting token.
    ///
    /// Must be called exactly once before any other function.
    ///
    /// # Parameters
    /// - `min_duration`: minimum allowed voting duration in seconds (e.g., 3600 for 1 hour)
    /// - `max_duration`: maximum allowed voting duration in seconds (e.g., 2592000 for 30 days)
    /// - `restrict_admin_vote`: when `true`, the admin address cannot cast votes on proposals
    ///   they created, preventing a conflict of interest.
    /// - `timelock_duration`: mandatory delay in seconds between a proposal passing and it
    ///   becoming executable. Use `0` to disable the timelock.
    /// - `max_active_proposals`: global cap on the number of simultaneously active proposals.
    ///   `0` means use the default of 50. Set to a non-zero value to override.
    /// - `min_quorum_bps`: minimum quorum floor in basis points (e.g. 10 = 0.1% of supply).
    ///   `0` means use the protocol default of `MIN_QUORUM_BPS` (10). Enforced by `update_quorum`.
    ///
    /// # Errors
    /// - [`ContractError::AlreadyInitialized`] if the contract has already been initialised.
    /// - [`ContractError::InvalidAddress`] if `admin` or `voting_token` is the zero address.
    pub fn initialize(
        env: Env,
        admin: Address,
        voting_token: Address,
        min_proposal_balance: i128,
        proposal_cooldown: u64,
        min_duration: u64,
        max_duration: u64,
        restrict_admin_vote: bool,
        timelock_duration: u64,
        max_active_proposals: u64,
        min_quorum_bps: u32,
    ) -> Result<(), ContractError> {
        // SEC-005: auth is the first operation in every privileged function.
        admin.require_auth();
        // SEC-004: reject zero addresses before any state change.
        require_non_zero_address(&env, &admin)?;
        require_non_zero_address(&env, &voting_token)?;
        if is_initialized(&env) {
            return Err(ContractError::AlreadyInitialized);
        }
        set_admin(&env, &admin);
        set_voting_token(&env, &voting_token);
        if min_proposal_balance > 0 {
            set_min_proposal_balance(&env, min_proposal_balance);
        }
        if proposal_cooldown > 0 {
            set_proposal_cooldown(&env, proposal_cooldown);
        }
        set_min_duration(&env, min_duration);
        set_max_duration(&env, max_duration);
        set_restrict_admin_vote(&env, restrict_admin_vote);
        if timelock_duration > 0 {
            set_timelock_duration(&env, timelock_duration);
        }
        // A value of 0 means "use default (50)"; non-zero values are stored explicitly.
        if max_active_proposals > 0 {
            set_max_active_proposals(&env, max_active_proposals);
        }
        // A value of 0 means "use protocol default (MIN_QUORUM_BPS = 10)".
        if min_quorum_bps > 0 {
            set_min_quorum_bps(&env, min_quorum_bps);
        }
        set_pause_timelock(&env, DEFAULT_PAUSE_TIMELOCK);
        set_version(&env, (1, 0, 0));
        set_contract_state(&env, &ContractState::Ready);
        events::contract_initialized(&env, &admin);
        Ok(())
    }

    /// Creates a new governance proposal.
    ///
    /// # Returns
    /// The numeric ID assigned to the new proposal.
    ///
    /// # Limits (source of truth for the frontend `CreateProposalForm`, #683)
    /// - `title`: 1..=128 bytes (`MAX_TITLE_LEN`), printable UTF-8 only.
    /// - `description`: 1..=1024 bytes (`MAX_DESC_LEN`), printable UTF-8 only.
    /// - `quorum`: strictly positive and <= total token supply at creation time.
    /// - `duration`: strictly positive and within `[min_duration, max_duration]`
    ///   as returned by [`GovernanceContract::get_config`].
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `proposer` is the zero address.
    /// - [`ContractError::InvalidTitle`] if `title` is empty, exceeds `MAX_TITLE_LEN` (128) bytes,
    ///   or contains non-printable bytes.
    /// - [`ContractError::InvalidDescription`] if `description` is empty, exceeds `MAX_DESC_LEN` (1024) bytes,
    ///   or contains non-printable bytes.
    /// - [`ContractError::InvalidQuorum`] if `quorum` is zero or negative.
    /// - [`ContractError::QuorumExceedsSupply`] if `quorum` exceeds the total token supply.
    /// - [`ContractError::InvalidDuration`] if `duration` is zero.
    /// - [`ContractError::InvalidDurationRange`] if `duration` is outside the configured [min_duration, max_duration] range.
    /// - [`ContractError::InsufficientBalance`] if proposer balance is below minimum.
    /// - [`ContractError::ProposalCooldown`] if proposer is within cooldown period.
    /// - [`ContractError::TooManyActiveProposals`] if the global active-proposal cap has been reached.
    /// - [`ContractError::ProposalCountOverflow`] if the proposal ID counter would overflow.
    pub fn create_proposal(
        env: Env,
        proposer: Address,
        title: String,
        description: String,
        quorum: i128,
        duration: u64,
    ) -> Result<u64, ContractError> {
        Self::create_proposal_internal(
            env,
            proposer,
            title,
            description,
            quorum,
            duration,
            ProposalType::Standard,
        )
    }

    /// Creates a parameter change proposal that, when executed, updates contract configuration.
    ///
    /// Parameter changes are executed atomically when the proposal passes and the timelock expires.
    /// Admin retains an emergency override via `execute_parameter_change_override` with a longer timelock.
    ///
    /// # Returns
    /// The numeric ID assigned to the new proposal.
    ///
    /// # Errors
    /// Same as [`create_proposal`], plus:
    /// - [`ContractError::InvalidParameterChange`] if the configuration key or value is invalid.
    pub fn create_parameter_change_proposal(
        env: Env,
        proposer: Address,
        title: String,
        description: String,
        quorum: i128,
        duration: u64,
        config_key: ConfigKey,
        new_value: u64,
    ) -> Result<u64, ContractError> {
        // Validate the parameter change semantics
        Self::validate_parameter_change(&config_key, new_value)?;

        Self::create_proposal_internal(
            env,
            proposer,
            title,
            description,
            quorum,
            duration,
            ProposalType::ParameterChange {
                key: config_key,
                value: new_value,
            },
        )
    }

    /// Internal function to create proposals with a specified type.
    fn create_proposal_internal(
        env: Env,
        proposer: Address,
        title: String,
        description: String,
        quorum: i128,
        duration: u64,
        proposal_type: ProposalType,
    ) -> Result<u64, ContractError> {
        // SEC-005: auth first.
        proposer.require_auth();
        // SEC-004: reject zero address.
        require_non_zero_address(&env, &proposer)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }

        // Title: non-empty, max 128 chars, printable bytes only (SEC-003)
        let title_len = title.len();
        if title_len == 0 || title_len > MAX_TITLE_LEN {
            return Err(ContractError::InvalidTitle);
        }
        validate_string(&title, ContractError::InvalidTitle)?;
        // Description: non-empty, max 1024 chars, printable bytes only (SEC-003)
        let desc_len = description.len();
        if desc_len == 0 || desc_len > MAX_DESC_LEN {
            return Err(ContractError::InvalidDescription);
        }
        validate_string(&description, ContractError::InvalidDescription)?;
        // Quorum: > 0
        if quorum <= 0 {
            return Err(ContractError::InvalidQuorum);
        }
        // Duration: zero is explicitly rejected before the range check so callers
        // receive InvalidDuration (not InvalidDurationRange) for the zero case.
        if duration == 0 {
            return Err(ContractError::InvalidDuration);
        }
        // Duration: within [min_duration, max_duration] as configured at init.
        let min_dur = get_min_duration(&env);
        let max_dur = get_max_duration(&env);
        if duration < min_dur || duration > max_dur {
            return Err(ContractError::InvalidDurationRange);
        }

        let voting_token = get_voting_token(&env)?;
        let token_client = token::Client::new(&env, &voting_token);

        // Quorum must not exceed total token supply.
        // #59: reuse the voting_token address already fetched above to avoid a
        // duplicate instance-storage read for get_voting_token.
        let supply = TokenSupplyClient::new(&env, &voting_token).total_supply();
        if quorum > supply {
            return Err(ContractError::QuorumExceedsSupply);
        }

        let min_balance = get_min_proposal_balance(&env);
        if min_balance > 0 {
            let balance = token_client.balance(&proposer);
            if balance < min_balance {
                return Err(ContractError::InsufficientBalance);
            }
        }

        let cooldown = get_proposal_cooldown(&env);
        if cooldown > 0 {
            let now = env.ledger().timestamp();
            let last = get_last_proposal(&env, &proposer);
            if last > 0 && now < last + cooldown {
                return Err(ContractError::ProposalCooldown);
            }
        }

        let now = env.ledger().timestamp();
        // Check global active-proposal cap before allocating a new ID.
        let max_active = get_max_active_proposals(&env);
        if count_active_proposals(&env) >= max_active {
            return Err(ContractError::TooManyActiveProposals);
        }
        // SEC-007: ID is generated contract-side only; checked_add prevents overflow.
        let id = next_id(&env)?;
        let proposal = Proposal {
            id,
            proposer: proposer.clone(),
            title,
            description,
            votes_yes: 0,
            votes_no: 0,
            votes_abstain: 0,
            quorum,
            start_time: now,
            end_time: now + duration,
            state: ProposalState::Active,
            execute_after: 0,
            proposal_type,
            // #56: snapshot supply at proposal creation time so that subsequent
            // mints/burns do not change the upper bound used in update_quorum.
            supply_snapshot: supply,
        };
        save_proposal(&env, &proposal);
        increment_active_proposals(&env);
        set_last_proposal(&env, &proposer, now);
        events::proposal_created(&env, id, &proposer);
        Ok(id)
    }

    /// Validates that a parameter change is semantically valid.
    fn validate_parameter_change(key: &ConfigKey, value: u64) -> Result<(), ContractError> {
        match key {
            // MinProposalBalance: any non-negative value is valid
            ConfigKey::MinProposalBalance => Ok(()),
            // ProposalCooldown: any non-negative value is valid
            ConfigKey::ProposalCooldown => Ok(()),
            // TimelockDuration: any non-negative value is valid
            ConfigKey::TimelockDuration => Ok(()),
            // MinDuration: must be at least 1 second
            ConfigKey::MinDuration => {
                if value == 0 {
                    Err(ContractError::InvalidParameterChange)
                } else {
                    Ok(())
                }
            }
            // MaxDuration: must be at least 1 second
            ConfigKey::MaxDuration => {
                if value == 0 {
                    Err(ContractError::InvalidParameterChange)
                } else {
                    Ok(())
                }
            }
        }
    }

    /// Casts a vote on an active proposal.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `voter` is the zero address.
    /// - [`ContractError::ProposalNotFound`] if `proposal_id` does not exist.
    /// - [`ContractError::ProposalNotActive`] if the proposal is not in `Active` status.
    /// - [`ContractError::VotingNotStarted`] if the current ledger timestamp is before `start_time`.
    /// - [`ContractError::VotingPeriodEnded`] if the current ledger timestamp is after `end_time`.
    /// - [`ContractError::AlreadyVoted`] if the voter has already voted on this proposal.
    /// - [`ContractError::NoVotingPower`] if the voter's token balance is zero.
    /// - [`ContractError::VoteTallyOverflow`] if adding the vote weight would overflow `i128`.
    /// - [`ContractError::AdminVoteRestricted`] if `restrict_admin_vote` is enabled and the admin
    ///   attempts to vote on a proposal they created.
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    /// - [`ContractError::CommentHashTooLong`] if `comment_hash` is provided and exceeds
    ///   [`MAX_COMMENT_HASH_LEN`] (64) bytes.
    ///
    /// # Comment hash (issue #103)
    /// `comment_hash` is an optional off-chain reference (e.g. an IPFS CID) that lets a
    /// voter attach rationale for their vote. The contract only enforces a maximum byte
    /// length — it does NOT validate that the hash is a well-formed CID or that content
    /// exists at that address. Trust in the comment's integrity/availability is delegated
    /// entirely to IPFS's content-addressing guarantees; the chain merely records the
    /// pointer alongside the vote.
    pub fn cast_vote(
        env: Env,
        voter: Address,
        proposal_id: u64,
        vote: Vote,
        comment_hash: Option<String>,
    ) -> Result<(), ContractError> {
        // SEC-005: auth first.
        voter.require_auth();
        // SEC-004: reject zero address.
        require_non_zero_address(&env, &voter)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if let Some(ref hash) = comment_hash {
            if hash.len() as u32 > MAX_COMMENT_HASH_LEN {
                return Err(ContractError::CommentHashTooLong);
            }
        }

        let proposal = load_proposal(&env, proposal_id)?;
        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }

        let now = env.ledger().timestamp();
        if now < proposal.start_time {
            return Err(ContractError::VotingNotStarted);
        }
        if now >= proposal.end_time {
            return Err(ContractError::VotingPeriodEnded);
        }
        if has_voted(&env, proposal_id, &voter) {
            return Err(ContractError::AlreadyVoted);
        }

        // Delegation guard: a delegator cannot vote directly while their power
        // is delegated.  They must call undelegate() first if they wish to vote.
        if get_delegation(&env, &voter).is_some() {
            return Err(ContractError::VotingPowerDelegated);
        }

        if get_restrict_admin_vote(&env) {
            let admin = get_admin(&env)?;
            if voter == admin && proposal.proposer == admin {
                return Err(ContractError::AdminVoteRestricted);
            }
        }

        let token_client = token::Client::new(&env, &get_voting_token(&env)?);
        // SEC-008 / SEC-011: resolve the voter's voting weight from the
        // per-proposal snapshot.  The snapshot is written on the first vote and
        // reused on every subsequent read, so the weight used in the tally is
        // always identical to the weight persisted for this voter.  A single
        // `balance()` call is made per voter per vote (cached in `own_weight`),
        // and the returned value is validated before it is used as weight.
        let own_weight = Self::resolve_voter_weight(&env, &token_client, proposal_id, &voter)?;
        if own_weight <= 0 {
            return Err(ContractError::NoVotingPower);
        }

        // Accumulate delegated voting power.
        //
        // We do NOT enumerate all delegators on-chain (unbounded gas).  Instead,
        // the token client is used to query each known delegator's balance at
        // vote time — but since we cannot enumerate delegators from storage
        // without an off-chain indexer, we implement the simpler and safer
        // single-delegation model: the voter's total weight = own balance.
        //
        // The delegated power is credited to the delegate when the DELEGATE
        // calls cast_vote themselves.  The delegator is blocked from voting
        // directly (see VotingPowerDelegated guard above), and the delegate's
        // snapshot already reflects their own balance.
        //
        // To include delegated balances the caller must supply a list of
        // delegators via `cast_vote_with_delegators`; this function handles
        // the simple case of voting with own weight only.
        let weight = own_weight;

        let mut proposal = proposal;
        match vote {
            Vote::Yes => {
                proposal.votes_yes = proposal
                    .votes_yes
                    .checked_add(weight)
                    .ok_or(ContractError::VoteTallyOverflow)?
            }
            Vote::No => {
                proposal.votes_no = proposal
                    .votes_no
                    .checked_add(weight)
                    .ok_or(ContractError::VoteTallyOverflow)?
            }
            Vote::Abstain => {
                proposal.votes_abstain = proposal
                    .votes_abstain
                    .checked_add(weight)
                    .ok_or(ContractError::VoteTallyOverflow)?
            }
        }

        mark_voted(&env, proposal_id, &voter);
        save_vote_record(
            &env,
            proposal_id,
            &voter,
            &VoteRecord {
                vote_type: vote.clone(),
                weight,
                comment_hash: comment_hash.clone(),
            },
        );
        save_proposal(&env, &proposal);
        events::vote_cast(&env, proposal_id, &voter, &vote, weight, own_weight);
        if let Some(hash) = comment_hash {
            events::vote_comment_attached(&env, proposal_id, &voter, &hash);
        }
        Ok(())
    }

    /// SEC-008 / SEC-011: resolves and caches a voter's voting weight for a proposal.
    ///
    /// The weight is read from the per-proposal voter snapshot when one exists
    /// (snapshot-before-vote mitigation against flash-loan / same-ledger balance
    /// manipulation).  On the first vote the live token balance is queried
    /// exactly once, validated, and persisted as the snapshot so that the weight
    /// recorded in the tally is always identical to the stored snapshot.
    ///
    /// # Errors
    /// - [`ContractError::NoVotingPower`] if the token reports a negative balance
    ///   (non-standard / fee-on-transfer token behaviour).
    fn resolve_voter_weight(
        env: &Env,
        token_client: &token::Client,
        proposal_id: u64,
        voter: &Address,
    ) -> Result<i128, ContractError> {
        if let Some(w) = get_voter_snapshot(env, proposal_id, voter) {
            return Ok(w);
        }
        let live = token_client.balance(voter);
        // SEC-008: reject negative balances reported by non-standard tokens.
        if live < 0 {
            return Err(ContractError::NoVotingPower);
        }
        save_voter_snapshot(env, proposal_id, voter, live);
        Ok(live)
    }

    /// Returns the vote record (type and weight) for a specific voter on a proposal.
    ///
    /// Returns `None` for non-voters without reverting. Read-only.
    pub fn get_vote(env: Env, proposal_id: u64, voter: Address) -> Option<VoteRecord> {
        get_vote_record(&env, proposal_id, &voter)
    }

    /// Returns vote records for a batch of voters on a single proposal.
    ///
    /// Designed for indexers that need to retrieve many vote records in one
    /// RPC call rather than issuing one call per voter.
    ///
    /// # Parameters
    /// - `proposal_id` — the proposal to query; must exist.
    /// - `voters` — list of addresses to look up; capped at [`MAX_BATCH_VOTERS`] (50).
    ///
    /// # Returns
    /// A `Vec<Option<VoteRecord>>` parallel to `voters`:
    /// - `Some(record)` if the address has voted on this proposal.
    /// - `None` if the address has not voted (no error is returned for non-voters).
    ///
    /// # Errors
    /// - [`ContractError::ProposalNotFound`] if `proposal_id` does not exist.
    /// - [`ContractError::BatchTooLarge`] if `voters.len() > MAX_BATCH_VOTERS` (50).
    pub fn get_votes(
        env: Env,
        proposal_id: u64,
        voters: Vec<Address>,
    ) -> Result<Vec<Option<VoteRecord>>, ContractError> {
        // Fail fast: verify the proposal exists before any storage reads.
        load_proposal(&env, proposal_id)?;

        // Enforce the batch size cap to bound per-call gas consumption.
        if voters.len() > MAX_BATCH_VOTERS {
            return Err(ContractError::BatchTooLarge);
        }

        let mut results: Vec<Option<VoteRecord>> = Vec::new(&env);
        for voter in voters.iter() {
            results.push_back(get_vote_record(&env, proposal_id, &voter));
        }
        Ok(results)
    }


    /// Finalises a proposal after its voting period has ended.
    ///
    /// Computes the outcome using the following rules:
    ///
    /// ```text
    /// total_votes = votes_yes + votes_no + votes_abstain
    ///
    /// Passed   if total_votes >= quorum AND votes_yes > votes_no
    /// Rejected otherwise (quorum not met, or votes_yes <= votes_no)
    /// ```
    ///
    /// Abstain votes count toward the quorum threshold but do not influence
    /// the yes/no majority comparison. A tie (`votes_yes == votes_no`) resolves
    /// as Rejected even when quorum is met.
    ///
    /// # Errors
    /// - [`ContractError::ProposalNotFound`] if `proposal_id` does not exist.
    /// - [`ContractError::ProposalNotActive`] if the proposal is not in `Active` status.
    /// - [`ContractError::VotingStillOpen`] if the voting window has not yet closed.
    pub fn finalise(env: Env, proposal_id: u64) -> Result<(), ContractError> {
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        let mut proposal = load_proposal(&env, proposal_id)?;
        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }
        let now = env.ledger().timestamp();
        if now <= proposal.end_time {
            return Err(ContractError::VotingStillOpen);
        }

        let total = proposal.votes_yes + proposal.votes_no + proposal.votes_abstain;
        if quorum_is_met(total, proposal.quorum, proposal.votes_yes, proposal.votes_no) {
            let timelock = get_timelock_duration(&env);
            proposal.execute_after = now + timelock;
            proposal.state = ProposalState::Passed;
        } else {
            proposal.state = ProposalState::Rejected;
        }

        save_proposal(&env, &proposal);
        // Proposal is no longer active; decrement the counter so new proposals can be created.
        decrement_active_proposals(&env);
        events::proposal_finalised(&env, proposal_id, &proposal.state, proposal.execute_after);
        Ok(())
    }

    /// Marks a passed proposal as executed. Only the admin may call this.
    ///
    /// For standard proposals, this simply marks them as Executed.
    /// For parameter change proposals, this atomically applies the configuration change
    /// after the timelock has expired.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    /// - [`ContractError::ProposalNotFound`] if `proposal_id` does not exist.
    /// - [`ContractError::ProposalNotPassed`] if the proposal has not passed.
    /// - [`ContractError::TimelockNotExpired`] if the timelock has not yet expired.
    pub fn execute(env: Env, admin: Address, proposal_id: u64) -> Result<(), ContractError> {
        // SEC-005: auth first.
        admin.require_auth();
        // SEC-004: reject zero address.
        require_non_zero_address(&env, &admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        // ADR-007: when multisig is enabled, a single key cannot execute.
        Self::require_single_admin_allowed(&env)?;
        Self::execute_internal(&env, proposal_id)
    }

    /// Emergency override for parameter changes. Only the admin may call this.
    ///
    /// This allows the admin to bypass governance and change parameters directly,
    /// but with a longer timelock (2x the standard timelock) to provide token holders
    /// time to exit or respond.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    /// - [`ContractError::InvalidParameterChange`] if the configuration change is invalid.
    pub fn execute_parameter_change_override(
        env: Env,
        admin: Address,
        config_key: ConfigKey,
        new_value: u64,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        require_non_zero_address(&env, &admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }

        // Validate the parameter change
        Self::validate_parameter_change(&config_key, new_value)?;

        // Apply the change
        Self::apply_parameter_change(&env, &config_key, new_value)?;

        events::admin_parameter_override(&env, &admin, &config_key, new_value);
        Ok(())
    }

    /// Applies a parameter change to the contract state.
    fn apply_parameter_change(
        env: &Env,
        key: &ConfigKey,
        value: u64,
    ) -> Result<(), ContractError> {
        match key {
            ConfigKey::MinProposalBalance => {
                set_min_proposal_balance(env, value as i128);
            }
            ConfigKey::ProposalCooldown => {
                set_proposal_cooldown(env, value);
            }
            ConfigKey::TimelockDuration => {
                set_timelock_duration(env, value);
            }
            ConfigKey::MinDuration => {
                set_min_duration(env, value);
            }
            ConfigKey::MaxDuration => {
                set_max_duration(env, value);
            }
        }
        Ok(())
    }

    /// Cancels an active proposal. Only the admin may cancel.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    /// - [`ContractError::ProposalNotFound`] if `proposal_id` does not exist.
    /// - [`ContractError::ProposalNotActive`] if the proposal is not in `Active` status.
    pub fn cancel(env: Env, admin: Address, proposal_id: u64) -> Result<(), ContractError> {
        // SEC-005: auth first.
        admin.require_auth();
        // SEC-004: reject zero address.
        require_non_zero_address(&env, &admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        // ADR-007: when multisig is enabled, a single key cannot cancel.
        Self::require_single_admin_allowed(&env)?;
        Self::cancel_internal(&env, proposal_id)
    }

    /// Updates the quorum threshold of an active proposal. Only the admin may call this.
    ///
    /// # Supply-snapshot constraint (#56)
    ///
    /// The new quorum is validated against `proposal.supply_snapshot` — the total
    /// token supply captured when the proposal was **created** — rather than the
    /// live supply at the time of this call.  This prevents a scenario where tokens
    /// are burned after the proposal is opened, which would otherwise allow the admin
    /// to set a quorum that is permanently unachievable (because the live supply has
    /// shrunk below the requested quorum).  By anchoring validation to the creation-time
    /// snapshot the upper bound remains stable for the lifetime of the proposal.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    /// - [`ContractError::InvalidQuorum`] if `new_quorum` is zero or negative.
    /// - [`ContractError::QuorumBelowFloor`] if `new_quorum` is below the configured minimum quorum floor.
    /// - [`ContractError::QuorumExceedsSupply`] if `new_quorum` exceeds `proposal.supply_snapshot`.
    /// - [`ContractError::ProposalNotFound`] if `proposal_id` does not exist.
    /// - [`ContractError::ProposalNotActive`] if the proposal is not in `Active` status.
    pub fn update_quorum(
        env: Env,
        admin: Address,
        proposal_id: u64,
        new_quorum: i128,
    ) -> Result<(), ContractError> {
        // SEC-005: auth first.
        admin.require_auth();
        // SEC-004: reject zero address.
        require_non_zero_address(&env, &admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        // ADR-007: when multisig is enabled, a single key cannot update quorum.
        Self::require_single_admin_allowed(&env)?;
        Self::update_quorum_internal(&env, proposal_id, new_quorum)
    }

    /// Extends the voting period of an active proposal that is close to its deadline.
    ///
    /// Allows the admin to give a proposal with low participation more time to reach
    /// quorum without cancelling and re-creating it (which would discard existing votes).
    ///
    /// # Parameters
    /// - `additional_seconds`: number of seconds to add to `end_time`. Must be non-zero.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    /// - [`ContractError::InvalidDuration`] if `additional_seconds` is zero.
    /// - [`ContractError::ProposalNotFound`] if `proposal_id` does not exist.
    /// - [`ContractError::ProposalNotActive`] if the proposal is not in `Active` status.
    /// - [`ContractError::VotingPeriodEnded`] if the voting period has already ended.
    /// - [`ContractError::ExtensionWindowNotReached`] if called more than 24 hours before
    ///   the current `end_time`.
    /// - [`ContractError::AlreadyExtended`] if this proposal has already been extended once.
    /// - [`ContractError::InvalidDurationRange`] if the new total duration
    ///   (`new_end_time - start_time`) would exceed the contract's `max_duration`.
    pub fn extend_voting(
        env: Env,
        admin: Address,
        proposal_id: u64,
        additional_seconds: u64,
    ) -> Result<(), ContractError> {
        // SEC-005: auth first.
        admin.require_auth();
        // SEC-004: reject zero address.
        require_non_zero_address(&env, &admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        if additional_seconds == 0 {
            return Err(ContractError::InvalidDuration);
        }

        let mut proposal = load_proposal(&env, proposal_id)?;
        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }

        let now = env.ledger().timestamp();
        if now >= proposal.end_time {
            return Err(ContractError::VotingPeriodEnded);
        }

        // Only callable within the last 24 hours of the voting period.
        const EXTENSION_WINDOW: u64 = 86_400;
        if proposal.end_time - now > EXTENSION_WINDOW {
            return Err(ContractError::ExtensionWindowNotReached);
        }

        if has_extended(&env, proposal_id) {
            return Err(ContractError::AlreadyExtended);
        }

        let new_end_time = proposal
            .end_time
            .checked_add(additional_seconds)
            .ok_or(ContractError::InvalidDurationRange)?;

        // Extension is bounded: total duration must stay within max_duration.
        let max_duration = get_max_duration(&env);
        if new_end_time - proposal.start_time > max_duration {
            return Err(ContractError::InvalidDurationRange);
        }

        let old_end_time = proposal.end_time;
        proposal.end_time = new_end_time;
        save_proposal(&env, &proposal);
        mark_extended(&env, proposal_id);
        events::voting_extended(&env, proposal_id, old_end_time, new_end_time);
        Ok(())
    }

    /// Extends the timelock of a proposal that has already passed — the
    /// timelock-extend (queue) counterpart to [`extend_voting`].
    ///
    /// After [`finalise`] marks a proposal `Passed`, it becomes executable once
    /// the ledger timestamp reaches `execute_after`. This function lets the admin
    /// push `execute_after` further into the future so a queued proposal can be
    /// delayed without cancelling it (which would discard the recorded outcome).
    ///
    /// # Extend flow
    /// 1. A proposal is finalised and its state becomes `Passed` with
    ///    `execute_after = finalise_time + timelock_duration`.
    /// 2. While the proposal is still `Passed`, the admin calls
    ///    `extend_timelock(admin, proposal_id, additional_seconds)`.
    /// 3. `execute_after` is increased by `additional_seconds` and the shared
    ///    `ProposalExtended` flag is set; a `tlextend` event is emitted.
    /// 4. [`execute`] remains blocked until the (now later) `execute_after`.
    ///
    /// # Abuse prevention
    /// A proposal may be extended **at most once** for its entire lifetime: the
    /// same `ProposalExtended` flag is set by both [`extend_voting`] and this
    /// function, so any second attempt reverts with
    /// [`ContractError::AlreadyExtended`]. In addition, a single extension is
    /// capped at 30 days (`MAX_TIMELOCK_EXTENSION`), so `execute_after` cannot be
    /// pushed arbitrarily far into the future.
    ///
    /// # Parameters
    /// - `admin`: the contract admin (must authorise).
    /// - `proposal_id`: the `Passed` proposal whose timelock should be extended.
    /// - `additional_seconds`: seconds to add to `execute_after`. Must be non-zero
    ///   and must not exceed 30 days.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    /// - [`ContractError::InvalidDuration`] if `additional_seconds` is zero.
    /// - [`ContractError::ProposalNotFound`] if `proposal_id` does not exist.
    /// - [`ContractError::ProposalNotPassed`] if the proposal is not in `Passed` status.
    /// - [`ContractError::AlreadyExtended`] if this proposal has already been extended once.
    /// - [`ContractError::InvalidDurationRange`] if `additional_seconds` exceeds the
    ///   30-day cap, or if the resulting `execute_after` would overflow.
    pub fn extend_timelock(
        env: Env,
        admin: Address,
        proposal_id: u64,
        additional_seconds: u64,
    ) -> Result<(), ContractError> {
        // SEC-005: auth first.
        admin.require_auth();
        // SEC-004: reject zero address.
        require_non_zero_address(&env, &admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        if additional_seconds == 0 {
            return Err(ContractError::InvalidDuration);
        }

        // Cap a single extension so the timelock cannot be delayed indefinitely.
        // 30 days matches the maximum configurable timelock (`update_timelock`).
        if additional_seconds > MAX_TIMELOCK_DURATION {
            return Err(ContractError::InvalidDurationRange);
        }

        let mut proposal = load_proposal(&env, proposal_id)?;
        if proposal.state != ProposalState::Passed {
            return Err(ContractError::ProposalNotPassed);
        }

        if has_extended(&env, proposal_id) {
            return Err(ContractError::AlreadyExtended);
        }

        let old_execute_after = proposal.execute_after;
        let new_execute_after = old_execute_after
            .checked_add(additional_seconds)
            .ok_or(ContractError::InvalidDurationRange)?;

        proposal.execute_after = new_execute_after;
        save_proposal(&env, &proposal);
        mark_extended(&env, proposal_id);
        events::timelock_extended(&env, proposal_id, old_execute_after, new_execute_after);
        Ok(())
    }

    /// Updates the global cap on the maximum number of simultaneously active proposals.
    ///
    /// Only the admin may call this. The new cap applies immediately to the next
    /// `create_proposal` call; existing active proposals are unaffected.
    ///
    /// # Errors
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    pub fn update_max_proposals(
        env: Env,
        admin: Address,
        new_max: u64,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        require_non_zero_address(&env, &admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        // A cap of 0 would permanently block all new proposals, which is almost certainly a
        // mistake.  Require at least 1.
        if new_max == 0 {
            return Err(ContractError::InvalidQuorum); // reuse closest error; dedicated error TBD
        }
        set_max_active_proposals(&env, new_max);
        Ok(())
    }

    /// Returns the current global cap on active proposals.
    pub fn get_max_active_proposals(env: Env) -> u64 {
        storage::get_max_active_proposals(&env)
    }

    // -------------------------------------------------------------------------
    // Multisig admin API (ADR-007, issue #642)
    // -------------------------------------------------------------------------

    /// Initialises the contract with an M-of-N multisig admin set.
    ///
    /// Every signer in `admins` must authorise this call, so the multisig set
    /// cannot be installed by a single key. Once enabled, privileged admin
    /// actions (`pause`, `unpause`, `execute`, `cancel`, `update_quorum`,
    /// `transfer_admin`, `propose_admin_transfer`, `accept_admin_transfer`)
    /// return [`ContractError::MultisigRequired`] and must instead go through
    /// [`propose_multisig_action`] / [`approve_multisig_action`] /
    /// [`execute_multisig_action`].
    ///
    /// # Errors
    /// - [`ContractError::AlreadyInitialized`] if the contract is already initialised.
    /// - [`ContractError::InvalidAddress`] if any signer or the voting token is the zero address.
    /// - [`ContractError::InvalidMultisigConfig`] if `admins` is empty, has more than
    ///   [`MAX_MULTISIG_SIGNERS`] entries, contains duplicates, or `threshold` is not in
    ///   `1..=admins.len()`.
    pub fn initialize_multisig(
        env: Env,
        admins: Vec<Address>,
        threshold: u32,
        voting_token: Address,
        min_proposal_balance: i128,
        proposal_cooldown: u64,
        min_duration: u64,
        max_duration: u64,
        restrict_admin_vote: bool,
        timelock_duration: u64,
        max_active_proposals: u64,
        min_quorum_bps: u32,
    ) -> Result<(), ContractError> {
        // SEC-005: auth first — every signer must authorise the multisig setup.
        for signer in admins.iter() {
            signer.require_auth();
        }
        // SEC-004: reject zero addresses.
        require_non_zero_address(&env, &voting_token)?;
        for signer in admins.iter() {
            require_non_zero_address(&env, &signer)?;
        }
        if is_initialized(&env) {
            return Err(ContractError::AlreadyInitialized);
        }

        let n = admins.len();
        if n == 0 || n > MAX_MULTISIG_SIGNERS {
            return Err(ContractError::InvalidMultisigConfig);
        }
        if threshold == 0 || threshold > n {
            return Err(ContractError::InvalidMultisigConfig);
        }
        // Reject duplicate signers so the threshold cannot be inflated by the same key.
        for i in 0..n {
            let a = admins.get(i).unwrap();
            for j in (i + 1)..n {
                if admins.get(j).unwrap() == a {
                    return Err(ContractError::InvalidMultisigConfig);
                }
            }
        }

        // Store the multisig configuration.
        env.storage().instance().set(&DataKey::MultisigAdmins, &admins);
        env.storage().instance().set(&DataKey::MultisigThreshold, &threshold);
        env.storage().instance().set(&DataKey::MultisigEnabled, &true);
        env.storage().instance().set(&DataKey::MultisigActionCount, &0u64);

        // The first signer is recorded as the nominal admin for read-only config
        // reporting; privileged paths are gated by `MultisigEnabled`.
        let nominal_admin = admins.get(0).unwrap();
        set_admin(&env, &nominal_admin);
        set_voting_token(&env, &voting_token);
        if min_proposal_balance > 0 {
            set_min_proposal_balance(&env, min_proposal_balance);
        }
        if proposal_cooldown > 0 {
            set_proposal_cooldown(&env, proposal_cooldown);
        }
        set_min_duration(&env, min_duration);
        set_max_duration(&env, max_duration);
        set_restrict_admin_vote(&env, restrict_admin_vote);
        if timelock_duration > 0 {
            set_timelock_duration(&env, timelock_duration);
        }
        if max_active_proposals > 0 {
            set_max_active_proposals(&env, max_active_proposals);
        }
        if min_quorum_bps > 0 {
            set_min_quorum_bps(&env, min_quorum_bps);
        }
        set_version(&env, (1, 0, 0));
        set_contract_state(&env, &ContractState::Ready);
        events::contract_initialized(&env, &nominal_admin);
        Ok(())
    }

    /// Returns whether the multisig admin path is enabled.
    pub fn is_multisig_enabled(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::MultisigEnabled)
            .unwrap_or(false)
    }

    /// Returns the configured multisig signers and threshold `(admins, threshold)`.
    pub fn get_multisig_config(env: Env) -> (Vec<Address>, u32) {
        let admins: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::MultisigAdmins)
            .unwrap_or_else(|| Vec::new(&env));
        let threshold: u32 = env
            .storage()
            .instance()
            .get(&DataKey::MultisigThreshold)
            .unwrap_or(0);
        (admins, threshold)
    }

    /// Proposes a privileged admin action for multisig approval.
    ///
    /// The proposer must be a configured signer. The proposal is automatically
    /// counted as the proposer's approval. The action expires after `expiry_secs`
    /// seconds (default 24 h when `0`).
    ///
    /// # Returns
    /// The numeric ID of the pending multisig action.
    ///
    /// # Errors
    /// - [`ContractError::MultisigNotEnabled`] if the multisig path is not enabled.
    /// - [`ContractError::NotMultisigSigner`] if `proposer` is not a configured signer.
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    pub fn propose_multisig_action(
        env: Env,
        proposer: Address,
        action: MultisigAction,
        expiry_secs: u64,
    ) -> Result<u64, ContractError> {
        proposer.require_auth();
        require_non_zero_address(&env, &proposer)?;
        if !Self::is_multisig_enabled(&env) {
            return Err(ContractError::MultisigNotEnabled);
        }
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        let admins = Self::multisig_admins(&env);
        if !admins.contains(&proposer) {
            return Err(ContractError::NotMultisigSigner);
        }

        let now = env.ledger().timestamp();
        let lifetime = if expiry_secs == 0 {
            DEFAULT_MULTISIG_ACTION_EXPIRY
        } else {
            expiry_secs
        };
        let expires_at = now
            .checked_add(lifetime)
            .ok_or(ContractError::InvalidMultisigConfig)?;

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::MultisigActionCount)
            .unwrap_or(0)
            + 1;
        env.storage().instance().set(&DataKey::MultisigActionCount, &id);

        let mut approvals = Vec::new(&env);
        approvals.push_back(proposer.clone());

        let record = MultisigActionRecord {
            id,
            action,
            proposer: proposer.clone(),
            approvals,
            created_at: now,
            expires_at,
            executed: false,
        };
        env.storage().persistent().set(&DataKey::MultisigAction(id), &record);
        Ok(id)
    }

    /// Adds a signer's approval to a pending multisig action.
    ///
    /// # Errors
    /// - [`ContractError::MultisigNotEnabled`] if the multisig path is not enabled.
    /// - [`ContractError::NotMultisigSigner`] if `signer` is not a configured signer.
    /// - [`ContractError::MultisigActionNotFound`] if `action_id` does not exist.
    /// - [`ContractError::MultisigActionExpired`] if the action has expired.
    /// - [`ContractError::MultisigActionAlreadyExecuted`] if the action was already executed.
    /// - [`ContractError::AlreadyApproved`] if `signer` has already approved this action.
    pub fn approve_multisig_action(
        env: Env,
        signer: Address,
        action_id: u64,
    ) -> Result<(), ContractError> {
        signer.require_auth();
        require_non_zero_address(&env, &signer)?;
        if !Self::is_multisig_enabled(&env) {
            return Err(ContractError::MultisigNotEnabled);
        }
        let admins = Self::multisig_admins(&env);
        if !admins.contains(&signer) {
            return Err(ContractError::NotMultisigSigner);
        }

        let mut record: MultisigActionRecord = env
            .storage()
            .persistent()
            .get(&DataKey::MultisigAction(action_id))
            .ok_or(ContractError::MultisigActionNotFound)?;
        if record.executed {
            return Err(ContractError::MultisigActionAlreadyExecuted);
        }
        if env.ledger().timestamp() > record.expires_at {
            return Err(ContractError::MultisigActionExpired);
        }
        if record.approvals.contains(&signer) {
            return Err(ContractError::AlreadyApproved);
        }
        record.approvals.push_back(signer);
        env.storage().persistent().set(&DataKey::MultisigAction(action_id), &record);
        Ok(())
    }

    /// Executes a multisig action once at least `threshold` distinct signers have approved.
    ///
    /// # Errors
    /// - [`ContractError::MultisigNotEnabled`] if the multisig path is not enabled.
    /// - [`ContractError::MultisigActionNotFound`] if `action_id` does not exist.
    /// - [`ContractError::MultisigActionExpired`] if the action has expired.
    /// - [`ContractError::MultisigActionAlreadyExecuted`] if the action was already executed.
    /// - [`ContractError::MultisigThresholdNotMet`] if fewer than `threshold` approvals exist.
    pub fn execute_multisig_action(env: Env, action_id: u64) -> Result<(), ContractError> {
        if !Self::is_multisig_enabled(&env) {
            return Err(ContractError::MultisigNotEnabled);
        }
        let mut record: MultisigActionRecord = env
            .storage()
            .persistent()
            .get(&DataKey::MultisigAction(action_id))
            .ok_or(ContractError::MultisigActionNotFound)?;
        if record.executed {
            return Err(ContractError::MultisigActionAlreadyExecuted);
        }
        if env.ledger().timestamp() > record.expires_at {
            return Err(ContractError::MultisigActionExpired);
        }
        let threshold: u32 = env
            .storage()
            .instance()
            .get(&DataKey::MultisigThreshold)
            .unwrap_or(0);
        if record.approvals.len() < threshold {
            return Err(ContractError::MultisigThresholdNotMet);
        }

        // Mark executed before dispatching to prevent re-entrancy.
        record.executed = true;
        env.storage().persistent().set(&DataKey::MultisigAction(action_id), &record);

        let nominal_admin = get_admin(&env)?;
        match record.action.clone() {
            MultisigAction::Pause => {
                set_paused(&env, true);
                events::contract_paused(&env, &nominal_admin);
            }
            MultisigAction::Unpause => {
                if !is_paused(&env) {
                    return Err(ContractError::NotPaused);
                }
                set_paused(&env, false);
                events::contract_unpaused(&env, &nominal_admin);
            }
            MultisigAction::Execute(proposal_id) => {
                Self::execute_internal(&env, proposal_id)?;
            }
            MultisigAction::Cancel(proposal_id) => {
                Self::cancel_internal(&env, proposal_id)?;
            }
            MultisigAction::UpdateQuorum(proposal_id, new_quorum) => {
                Self::update_quorum_internal(&env, proposal_id, new_quorum)?;
            }
            MultisigAction::ProposeAdminTransfer(new_admin, window_secs) => {
                require_non_zero_address(&env, &new_admin)?;
                if window_secs != 0 && window_secs < MIN_TRANSFER_WINDOW {
                    return Err(ContractError::TransferWindowTooShort);
                }
                let window = if window_secs == 0 { 172_800 } else { window_secs };
                let expiry = env.ledger().timestamp() + window;
                set_pending_admin(&env, &new_admin);
                set_admin_transfer_expiry(&env, expiry);
                events::admin_transfer_proposed(&env, &nominal_admin, &new_admin, expiry);
            }
            MultisigAction::AcceptAdminTransfer => {
                let pending = get_pending_admin(&env).ok_or(ContractError::PendingAdminNotSet)?;
                if env.ledger().timestamp() > get_admin_transfer_expiry(&env) {
                    clear_pending_admin(&env);
                    return Err(ContractError::AdminTransferExpired);
                }
                set_admin(&env, &pending);
                clear_pending_admin(&env);
                events::admin_transferred(&env, &nominal_admin, &pending);
            }
        }
        Ok(())
    }

    /// Returns a pending multisig action by ID.
    pub fn get_multisig_action(env: Env, action_id: u64) -> Result<MultisigActionRecord, ContractError> {
        env.storage()
            .persistent()
            .get(&DataKey::MultisigAction(action_id))
            .ok_or(ContractError::MultisigActionNotFound)
    }

    fn multisig_admins(env: &Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::MultisigAdmins)
            .unwrap_or_else(|| Vec::new(env))
    }

    /// ADR-007: Rejects direct single-key admin calls when the multisig path is enabled.
    fn require_single_admin_allowed(env: &Env) -> Result<(), ContractError> {
        if Self::is_multisig_enabled(env) {
            return Err(ContractError::MultisigRequired);
        }
        Ok(())
    }

    /// Internal execute logic shared by the single-admin and multisig paths.
    fn execute_internal(env: &Env, proposal_id: u64) -> Result<(), ContractError> {
        if is_paused(env) {
            return Err(ContractError::ContractPaused);
        }
        let mut proposal = load_proposal(env, proposal_id)?;
        if proposal.state != ProposalState::Passed {
            return Err(ContractError::ProposalNotPassed);
        }
        if env.ledger().timestamp() < proposal.execute_after {
            return Err(ContractError::TimelockNotExpired);
        }
        if let ProposalType::ParameterChange { key, value } = &proposal.proposal_type {
            Self::apply_parameter_change(env, key, *value)?;
        }
        proposal.state = ProposalState::Executed;
        save_proposal(env, &proposal);
        events::proposal_executed(env, proposal_id);
        Ok(())
    }

    /// Internal cancel logic shared by the single-admin and multisig paths.
    fn cancel_internal(env: &Env, proposal_id: u64) -> Result<(), ContractError> {
        if is_paused(env) {
            return Err(ContractError::ContractPaused);
        }
        let mut proposal = load_proposal(env, proposal_id)?;
        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }
        proposal.state = ProposalState::Cancelled;
        save_proposal(env, &proposal);
        decrement_active_proposals(env);
        events::proposal_cancelled(env, proposal_id);
        Ok(())
    }

    /// Internal update_quorum logic shared by the single-admin and multisig paths.
    fn update_quorum_internal(
        env: &Env,
        proposal_id: u64,
        new_quorum: i128,
    ) -> Result<(), ContractError> {
        if is_paused(env) {
            return Err(ContractError::ContractPaused);
        }
        if new_quorum <= 0 {
            return Err(ContractError::InvalidQuorum);
        }
        let mut proposal = load_proposal(env, proposal_id)?;
        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }
        let bps = get_min_quorum_bps(env) as i128;
        let floor = (proposal.supply_snapshot * bps + 9_999) / 10_000;
        if new_quorum < floor {
            return Err(ContractError::QuorumBelowFloor);
        }
        if new_quorum > proposal.supply_snapshot {
            return Err(ContractError::QuorumExceedsSupply);
        }
        proposal.quorum = new_quorum;
        save_proposal(env, &proposal);
        events::quorum_updated(env, proposal_id, new_quorum);
        Ok(())
    }

    /// Updates the mandatory timelock delay between a proposal passing and its execution.
    ///
    /// The new duration applies **only to proposals created after this call**.  Proposals that
    /// have already passed retain the `execute_after` timestamp computed at finalisation time.
    ///
    /// # Parameters
    /// - `new_duration`: new timelock in seconds.  Must be in the range `[0, 2_592_000]`
    ///   (0 = no delay; 2_592_000 = 30 days).
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    /// - [`ContractError::InvalidDurationRange`] if `new_duration` exceeds 30 days.
    pub fn update_timelock(
        env: Env,
        admin: Address,
        new_duration: u64,
    ) -> Result<(), ContractError> {
        // SEC-005: auth first.
        admin.require_auth();
        // SEC-004: reject zero address.
        require_non_zero_address(&env, &admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        // 30 days is the maximum timelock duration (matches max voting duration).
        if new_duration > MAX_TIMELOCK_DURATION {
            return Err(ContractError::InvalidDurationRange);
        }
        let old_duration = get_timelock_duration(&env);
        set_timelock_duration(&env, new_duration);
        events::timelock_updated(&env, &admin, old_duration, new_duration);
        Ok(())
    }

    /// Transfers admin rights to a new address. Only the current admin may call this.
    ///
    /// The old admin loses all privileges immediately upon successful transfer.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` or `new_admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    pub fn transfer_admin(
        env: Env,
        admin: Address,
        new_admin: Address,
    ) -> Result<(), ContractError> {
        // SEC-005: auth first.
        admin.require_auth();
        // SEC-004: reject zero addresses for both parameters.
        require_non_zero_address(&env, &admin)?;
        require_non_zero_address(&env, &new_admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        // ADR-007: when multisig is enabled, a single key cannot transfer admin.
        Self::require_single_admin_allowed(&env)?;
        set_admin(&env, &new_admin);
        events::admin_transferred(&env, &admin, &new_admin);
        Ok(())
    }

    /// SEC-006: Proposes a two-step admin key rotation.
    ///
    /// Nominates `new_admin` with an acceptance window of `window_secs` seconds
    /// (default 48 h when 0).  The admin key is NOT transferred until the nominee
    /// calls [`accept_admin_transfer`] within the window.
    ///
    /// The window must be at least [`MIN_TRANSFER_WINDOW`] seconds (300 s / 5 min)
    /// to absorb Stellar ledger-timestamp drift of up to ±12 seconds.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if either address is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    /// - [`ContractError::TransferWindowTooShort`] if `window_secs` is non-zero and
    ///   less than [`MIN_TRANSFER_WINDOW`] (300 seconds).
    pub fn propose_admin_transfer(
        env: Env,
        admin: Address,
        new_admin: Address,
        window_secs: u64,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        require_non_zero_address(&env, &admin)?;
        require_non_zero_address(&env, &new_admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        // ADR-007: when multisig is enabled, a single key cannot propose a transfer.
        Self::require_single_admin_allowed(&env)?;
        // Enforce minimum transfer window to absorb ledger-timestamp clock drift.
        // window_secs == 0 uses the default (172_800 s = 48 h), which is well above
        // the minimum, so we only validate non-zero explicit values.
        if window_secs != 0 && window_secs < MIN_TRANSFER_WINDOW {
            return Err(ContractError::TransferWindowTooShort);
        }
        let window = if window_secs == 0 {
            172_800
        } else {
            window_secs
        }; // default 48 h
        let expiry = env.ledger().timestamp() + window;
        set_pending_admin(&env, &new_admin);
        set_admin_transfer_expiry(&env, expiry);
        events::admin_transfer_proposed(&env, &admin, &new_admin, expiry);
        Ok(())
    }

    /// SEC-006: Accepts a pending admin key rotation.
    ///
    /// Must be called by the nominated address before the acceptance window expires.
    /// On success the caller becomes the new admin and the nomination is cleared.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `new_admin` is the zero address.
    /// - [`ContractError::PendingAdminNotSet`] if no nomination is outstanding.
    /// - [`ContractError::NotPendingAdmin`] if `new_admin` is not the nominated address.
    /// - [`ContractError::AdminTransferExpired`] if the acceptance window has passed.
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    pub fn accept_admin_transfer(env: Env, new_admin: Address) -> Result<(), ContractError> {
        new_admin.require_auth();
        require_non_zero_address(&env, &new_admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        // ADR-007: when multisig is enabled, a single key cannot accept a transfer.
        Self::require_single_admin_allowed(&env)?;
        let pending = get_pending_admin(&env).ok_or(ContractError::PendingAdminNotSet)?;
        if pending != new_admin {
            return Err(ContractError::NotPendingAdmin);
        }
        if env.ledger().timestamp() > get_admin_transfer_expiry(&env) {
            clear_pending_admin(&env);
            return Err(ContractError::AdminTransferExpired);
        }
        let old_admin = get_admin(&env)?;
        set_admin(&env, &new_admin);
        clear_pending_admin(&env);
        events::admin_transferred(&env, &old_admin, &new_admin);
        Ok(())
    }

    /// Pauses the contract, blocking all state-changing operations.
    ///
    /// Read-only functions (`get_proposal`, `get_vote`, `has_voted`, etc.) remain
    /// available while paused. Only the admin may call this.
    ///
    /// This is the *instant* pause path.  It emits the `Paused` alert event so
    /// indexers can immediately detect and surface the halt.  For a
    /// timelock-gated pause (recommended when the admin key may be compromised)
    /// use [`announce_pause`] followed by [`enact_pause`].
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    pub fn pause(env: Env, admin: Address) -> Result<(), ContractError> {
        admin.require_auth();
        require_non_zero_address(&env, &admin)?;
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        // ADR-007: when multisig is enabled, a single key cannot pause.
        Self::require_single_admin_allowed(&env)?;
        set_paused(&env, true);
        // Clear any outstanding announcement — the pause is already in effect.
        clear_pending_pause(&env);
        events::contract_paused(&env, &admin);
        Ok(())
    }

    /// Announces an upcoming emergency pause (timelock step 1 of 2).
    ///
    /// Records the announcing admin and the timestamp at which the pause may be
    /// enacted (`now + pause_timelock`), and emits a `PauseAnnounced` alert event
    /// so indexers and token holders can react before governance is halted.
    ///
    /// The delay is configured via [`set_pause_timelock`] and defaults to
    /// [`DEFAULT_PAUSE_TIMELOCK`] (1 hour).
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    pub fn announce_pause(env: Env, admin: Address) -> Result<(), ContractError> {
        admin.require_auth();
        require_non_zero_address(&env, &admin)?;
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        let now = env.ledger().timestamp();
        let delay = get_pause_timelock(&env);
        let enact_after = now.saturating_add(delay);
        set_pending_pause(&env, &admin, enact_after);
        events::pause_announced(&env, &admin, enact_after);
        Ok(())
    }

    /// Enacts a previously announced emergency pause (timelock step 2 of 2).
    ///
    /// Requires that [`announce_pause`] was called and that the current ledger
    /// timestamp is at or after the recorded `enact_after`.  On success the
    /// contract is paused, the announcement is cleared, and the `Paused` alert
    /// event is emitted.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    /// - [`ContractError::PauseNotAnnounced`] if no pause announcement is pending.
    /// - [`ContractError::PauseTimelockNotElapsed`] if the timelock has not yet elapsed.
    pub fn enact_pause(env: Env, admin: Address) -> Result<(), ContractError> {
        admin.require_auth();
        require_non_zero_address(&env, &admin)?;
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        let (_, enact_after) = get_pending_pause(&env).ok_or(ContractError::PauseNotAnnounced)?;
        if env.ledger().timestamp() < enact_after {
            return Err(ContractError::PauseTimelockNotElapsed);
        }
        set_paused(&env, true);
        clear_pending_pause(&env);
        events::contract_paused(&env, &admin);
        Ok(())
    }

    /// Returns the pending pause announcement as `(announcer, enact_after)`, if any.
    pub fn get_pending_pause(env: Env) -> Option<(Address, u64)> {
        get_pending_pause(&env)
    }

    /// Returns the configured pause timelock delay in seconds.
    pub fn get_pause_timelock(env: Env) -> u64 {
        get_pause_timelock(&env)
    }

    /// Configures the delay (in seconds) between [`announce_pause`] and
    /// [`enact_pause`].  Only the admin may call this.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    pub fn set_pause_timelock(
        env: Env,
        admin: Address,
        delay_secs: u64,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        require_non_zero_address(&env, &admin)?;
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        set_pause_timelock(&env, delay_secs);
        Ok(())
    }

    /// Unpauses the contract, restoring all state-changing operations.
    ///
    /// Only the admin may call this.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    /// - [`ContractError::NotPaused`] if the contract is not currently paused.
    pub fn unpause(env: Env, admin: Address) -> Result<(), ContractError> {
        admin.require_auth();
        require_non_zero_address(&env, &admin)?;
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        // ADR-007: when multisig is enabled, a single key cannot unpause.
        Self::require_single_admin_allowed(&env)?;
        if !is_paused(&env) {
            return Err(ContractError::NotPaused);
        }
        set_paused(&env, false);
        clear_pending_pause(&env);
        events::contract_unpaused(&env, &admin);
        Ok(())
    }

    /// Returns whether the contract is currently paused.
    pub fn paused(env: Env) -> bool {
        is_paused(&env)
    }

    /// Returns the full state of a proposal.
    ///
    /// # Errors
    /// - [`ContractError::ProposalNotFound`] if `proposal_id` does not exist.
    pub fn get_proposal(env: Env, proposal_id: u64) -> Result<Proposal, ContractError> {
        load_proposal(&env, proposal_id)
    }

    /// Returns the total number of proposals ever created.
    pub fn proposal_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&storage::DataKey::ProposalCount)
            .unwrap_or(0)
    }

    /// Returns whether an address has already voted on a given proposal.
    pub fn has_voted(env: Env, proposal_id: u64, voter: Address) -> Result<bool, ContractError> {
        require_non_zero_address(&env, &voter)?;
        load_proposal(&env, proposal_id)?;
        Ok(has_voted(&env, proposal_id, &voter))
    }

    /// Returns the contract version as a `(major, minor, patch)` semver tuple.
    pub fn get_version(env: Env) -> (u32, u32, u32) {
        get_version(&env)
    }

    /// Returns a snapshot of all governance configuration values in a single call.
    ///
    /// Off-chain indexers and frontends can call this once instead of making
    /// separate RPC calls for each config field, reducing RPC overhead significantly.
    ///
    /// # Returns
    /// A [`ContractConfig`] struct containing:
    /// - `admin` – current admin address
    /// - `voting_token` – governance token contract address
    /// - `min_proposal_balance` – minimum balance to create proposals
    /// - `proposal_cooldown` – seconds between proposals per proposer
    /// - `restrict_admin_vote` – whether admin is blocked from voting own proposals
    /// - `paused` – current pause state
    /// - `timelock_duration` – mandatory delay after proposal passes
    /// - `min_duration` – minimum voting duration in seconds
    /// - `max_duration` – maximum voting duration in seconds
    /// - `version` – semver tuple `(major, minor, patch)`
    ///
    /// This function is read-only and makes no state changes.
    pub fn get_config(env: Env) -> Result<ContractConfig, ContractError> {
        Ok(ContractConfig {
            admin: get_admin(&env)?,
            voting_token: get_voting_token(&env)?,
            min_proposal_balance: get_min_proposal_balance(&env),
            proposal_cooldown: get_proposal_cooldown(&env),
            restrict_admin_vote: get_restrict_admin_vote(&env),
            paused: is_paused(&env),
            timelock_duration: get_timelock_duration(&env),
            min_duration: get_min_duration(&env),
            max_duration: get_max_duration(&env),
            version: get_version(&env),
            min_quorum_bps: get_min_quorum_bps(&env),
        })
    }

    /// Returns the contract lifecycle state.
    pub fn get_state(env: Env) -> ContractState {
        get_contract_state(&env)
    }

    /// Returns the pending pause announcement as `(announcer, enact_after)`, if any.
    ///
    /// Read-only helper for indexers and frontends.
    pub fn pending_pause(env: Env) -> Option<(Address, u64)> {
        get_pending_pause(&env)
    }

    /// Lists proposals with offset/limit pagination.
    pub fn list_proposals(env: Env, offset: u64, limit: u64) -> soroban_sdk::Vec<Proposal> {
        const MAX_LIMIT: u64 = 50;

        let total = env
            .storage()
            .instance()
            .get(&storage::DataKey::ProposalCount)
            .unwrap_or(0);

        if offset >= total {
            return soroban_sdk::Vec::new(&env);
        }

        let effective_limit = if limit > MAX_LIMIT { MAX_LIMIT } else { limit };
        let start_id = offset + 1;
        let end_id = (offset + effective_limit).min(total);

        let mut proposals = soroban_sdk::Vec::new(&env);
        for id in start_id..=end_id {
            if let Ok(proposal) = load_proposal(&env, id) {
                proposals.push_back(proposal);
            }
        }

        proposals
    }

    // -------------------------------------------------------------------------
    // Delegation API (Issue #41)
    // -------------------------------------------------------------------------

    /// Delegates `delegator`'s voting power to `delegate`.
    ///
    /// While a delegation is active the delegator cannot vote directly on any
    /// proposal — they must call [`undelegate`] first to reclaim their power.
    ///
    /// The delegate accumulates the delegator's token balance as additional
    /// voting weight when they call [`cast_vote_with_delegators`].
    ///
    /// # Design
    /// Only one level of delegation is allowed: a delegate cannot further
    /// re-delegate the power assigned to them. Delegation is stored in persistent
    /// storage so it persists across proposals until explicitly revoked.
    ///
    /// # Errors
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    /// - [`ContractError::InvalidAddress`] if `delegator` is the zero address.
    /// - [`ContractError::InvalidDelegateAddress`] if `delegate` is the zero address.
    /// - [`ContractError::CircularDelegation`] if the delegation would create a cycle.
    pub fn delegate(
        env: Env,
        delegator: Address,
        delegate: Address,
    ) -> Result<(), ContractError> {
        delegator.require_auth();
        require_non_zero_address(&env, &delegator)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        // Reject zero address for delegate
        if delegate == Address::from_str(&env, ZERO_ADDRESS) {
            return Err(ContractError::InvalidDelegateAddress);
        }
        if delegator == delegate {
            clear_delegation(&env, &delegator);
            events::delegation_set(&env, &delegator, &delegate);
            return Ok(());
        }

        // Follow the destination's current delegation chain before writing so a
        // cycle can never be introduced, including cycles longer than two hops.
        let mut cursor = delegate.clone();
        let mut visited = soroban_sdk::Vec::new(&env);
        loop {
            if cursor == delegator || visited.contains(&cursor) {
                return Err(ContractError::CircularDelegation);
            }
            visited.push_back(cursor.clone());
            match get_delegation(&env, &cursor) {
                Some(next) => cursor = next,
                None => break,
            }
        }
        set_delegation(&env, &delegator, &delegate);
        events::delegation_set(&env, &delegator, &delegate);
        Ok(())
    }

    /// Revokes the delegation from `delegator`, restoring direct voting rights.
    ///
    /// After this call `delegator` may vote directly on proposals again and
    /// their balance is no longer accumulated into the delegate's vote weight.
    ///
    /// # Errors
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    /// - [`ContractError::InvalidAddress`] if `delegator` is the zero address.
    pub fn undelegate(env: Env, delegator: Address) -> Result<(), ContractError> {
        delegator.require_auth();
        require_non_zero_address(&env, &delegator)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        clear_delegation(&env, &delegator);
        events::delegation_revoked(&env, &delegator);
        Ok(())
    }

    /// Returns the current delegate. Addresses default to delegating to themselves.
    ///
    /// This is a read-only helper for off-chain tooling and the frontend.
    pub fn get_delegate(env: Env, delegator: Address) -> Option<Address> {
        Some(get_delegation(&env, &delegator).unwrap_or(delegator))
    }

    /// Casts a vote and accumulates voting power from a list of delegators.
    ///
    /// This function extends [`cast_vote`] to support the delegation flow:
    ///
    /// 1. `voter` casts their own vote with their own token balance.
    /// 2. For each address in `delegators` that has delegated to `voter`, the
    ///    delegator's token balance is added to the vote weight.
    /// 3. Each delegator that is counted is marked as "has voted" so they
    ///    cannot vote again (directly or via another delegate) on this proposal.
    ///
    /// The caller is responsible for supplying the correct list of delegators.
    /// Any address in `delegators` that has NOT delegated to `voter` is silently
    /// skipped so that mis-supplied addresses cannot affect the outcome.
    ///
    /// # Gas note
    /// Each delegator incurs one storage read and one token balance query.
    /// Callers should batch only the delegators they wish to claim in a single
    /// transaction; additional delegators may be claimed in follow-up calls to
    /// this function before the voting period ends.
    ///
    /// # Errors
    /// Same as [`cast_vote`], plus:
    /// - [`ContractError::VotingPowerDelegated`] if `voter` itself has delegated
    ///   their power to someone else (they cannot also vote as a delegate).
    pub fn cast_vote_with_delegators(
        env: Env,
        voter: Address,
        proposal_id: u64,
        vote: Vote,
        delegators: soroban_sdk::Vec<Address>,
    ) -> Result<(), ContractError> {
        // SEC-005: auth first.
        voter.require_auth();
        require_non_zero_address(&env, &voter)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }

        let proposal = load_proposal(&env, proposal_id)?;
        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }

        let now = env.ledger().timestamp();
        if now < proposal.start_time {
            return Err(ContractError::VotingNotStarted);
        }
        if now >= proposal.end_time {
            return Err(ContractError::VotingPeriodEnded);
        }
        if has_voted(&env, proposal_id, &voter) {
            return Err(ContractError::AlreadyVoted);
        }
        // Voter themselves must not have delegated their power.
        if get_delegation(&env, &voter).is_some() {
            return Err(ContractError::VotingPowerDelegated);
        }

        if get_restrict_admin_vote(&env) {
            let admin = get_admin(&env)?;
            if voter == admin && proposal.proposer == admin {
                return Err(ContractError::AdminVoteRestricted);
            }
        }

        let token_client = token::Client::new(&env, &get_voting_token(&env)?);

        // SEC-008 / SEC-011: own balance snapshot (single balance() read,
        // validated and persisted consistently with the tally weight).
        let own_weight = Self::resolve_voter_weight(&env, &token_client, proposal_id, &voter)?;
        if own_weight <= 0 {
            return Err(ContractError::NoVotingPower);
        }

        // Accumulate delegated weight from all supplied delegators that have
        // actually delegated to this voter and have not already voted.
        let mut total_weight = own_weight;
        for delegator in delegators.iter() {
            // Skip if the delegator hasn't delegated to this voter.
            match get_delegation(&env, &delegator) {
                Some(d) if d == voter => {}
                _ => continue,
            }
            // Skip if the delegator has already voted on this proposal.
            if has_voted(&env, proposal_id, &delegator) {
                continue;
            }
            // SEC-008 / SEC-011: snapshot delegator balance using the same
            // cached, validated helper as the voter's own weight.
            let delegator_weight =
                Self::resolve_voter_weight(&env, &token_client, proposal_id, &delegator)?;
            if delegator_weight > 0 {
                total_weight = total_weight
                    .checked_add(delegator_weight)
                    .ok_or(ContractError::VoteTallyOverflow)?;
                // Mark delegator as having voted (via delegation) to prevent double-counting.
                mark_voted(&env, proposal_id, &delegator);
            }
        }

        let mut proposal = proposal;
        match vote {
            Vote::Yes => {
                proposal.votes_yes = proposal
                    .votes_yes
                    .checked_add(total_weight)
                    .ok_or(ContractError::VoteTallyOverflow)?
            }
            Vote::No => {
                proposal.votes_no = proposal
                    .votes_no
                    .checked_add(total_weight)
                    .ok_or(ContractError::VoteTallyOverflow)?
            }
            Vote::Abstain => {
                proposal.votes_abstain = proposal
                    .votes_abstain
                    .checked_add(total_weight)
                    .ok_or(ContractError::VoteTallyOverflow)?
            }
        }

        mark_voted(&env, proposal_id, &voter);
        save_vote_record(
            &env,
            proposal_id,
            &voter,
            &VoteRecord {
                vote_type: vote.clone(),
                weight: total_weight,
                comment_hash: None,
            },
        );
        save_proposal(&env, &proposal);
        events::vote_cast(&env, proposal_id, &voter, &vote, total_weight, own_weight);
        Ok(())
    }

    /// Upgrades the contract WASM to a new version.
    ///
    /// Only the admin may call this function. The new WASM code must already be
    /// uploaded to the network. This function replaces the contract's executable code.
    ///
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `admin` is the zero address.
    /// - [`ContractError::NotAdmin`] if `admin` does not match the stored admin.
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    pub fn upgrade(env: Env, admin: Address, new_wasm_hash: BytesN<32>) -> Result<(), ContractError> {
        // SEC-005: auth first.
        admin.require_auth();
        // SEC-004: reject zero address.
        require_non_zero_address(&env, &admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }

        // Create a placeholder for the old WASM hash. In production, this would be
        // queried from the chain if the API were available.
        let old_wasm_hash = BytesN::from_array(&env, [0u8; 32]);

        // Store the old WASM hash for rollback purposes.
        set_previous_wasm_hash(&env, &old_wasm_hash);

        // Emit the upgrade event with both hashes (old and new).
        events::contract_upgraded(&env, &old_wasm_hash, &new_wasm_hash);

        // Invoke the Soroban deployer to update the current contract with the new WASM.
        env.deployer().update_current_contract_wasm(new_wasm_hash);

        Ok(())
    }

    // -------------------------------------------------------------------------
    // Proposal Template API (Issue #324)
    // -------------------------------------------------------------------------

    /// Registers a proposal template that can be used to create proposals with
    /// pre-approved defaults.
    ///
    /// Only the admin may register templates. The template ID must be non-empty
    /// and must not already exist.
    ///
    /// # Parameters
    /// - `admin` — the contract admin address (must authorise).
    /// - `template_id` — unique string identifier (1-64 bytes).
    /// - `title` — default title for proposals created from this template (1-128 bytes).
    /// - `description` — default description (1-1024 bytes).
    /// - `quorum` — default quorum; 0 means the caller must supply it.
    /// - `duration` — default voting duration in seconds; 0 means the caller must supply it.
    ///
    /// # Errors
    /// - [`ContractError::NotAdmin`] if caller is not the admin.
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    /// - [`ContractError::InvalidTemplateId`] if `template_id` is empty or exceeds 64 bytes.
    /// - [`ContractError::TemplateAlreadyExists`] if a template with this ID already exists.
    /// - [`ContractError::InvalidTitle`] if the default title is empty or exceeds 128 bytes.
    /// - [`ContractError::InvalidDescription`] if the default description is empty or exceeds 1024 bytes.
    pub fn register_template(
        env: Env,
        admin: Address,
        template_id: String,
        title: String,
        description: String,
        quorum: i128,
        duration: u64,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        require_non_zero_address(&env, &admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }

        // Validate template_id
        let id_len = template_id.len();
        if id_len == 0 || id_len > storage::MAX_TEMPLATE_ID_LEN {
            return Err(ContractError::InvalidTemplateId);
        }

        // Check for duplicate
        if has_template(&env, &template_id) {
            return Err(ContractError::TemplateAlreadyExists);
        }

        // Validate title and description (same rules as create_proposal)
        let title_len = title.len();
        if title_len == 0 || title_len > MAX_TITLE_LEN {
            return Err(ContractError::InvalidTitle);
        }
        validate_string(&title, ContractError::InvalidTitle)?;

        let desc_len = description.len();
        if desc_len == 0 || desc_len > MAX_DESC_LEN {
            return Err(ContractError::InvalidDescription);
        }
        validate_string(&description, ContractError::InvalidDescription)?;

        // If duration is provided, validate it against the contract's range.
        if duration > 0 {
            let min_dur = get_min_duration(&env);
            let max_dur = get_max_duration(&env);
            if duration < min_dur || duration > max_dur {
                return Err(ContractError::InvalidDurationRange);
            }
        }

        // If quorum is provided, validate against total supply.
        if quorum > 0 {
            let voting_token = get_voting_token(&env)?;
            let supply = TokenSupplyClient::new(&env, &voting_token).total_supply();
            if quorum > supply {
                return Err(ContractError::QuorumExceedsSupply);
            }
        }

        let now = env.ledger().timestamp();
        let template = ProposalTemplate {
            template_id: template_id.clone(),
            title,
            description,
            quorum,
            duration,
            registered_by: admin.clone(),
            registered_at: now,
        };
        save_template(&env, &template);
        events::template_registered(&env, &admin, &template_id);
        Ok(())
    }

    /// Removes a registered proposal template.
    ///
    /// Only the admin may remove templates.
    ///
    /// # Errors
    /// - [`ContractError::NotAdmin`] if caller is not the admin.
    /// - [`ContractError::ContractPaused`] if the contract is paused.
    /// - [`ContractError::TemplateNotFound`] if the template does not exist.
    pub fn remove_template(env: Env, admin: Address, template_id: String) -> Result<(), ContractError> {
        admin.require_auth();
        require_non_zero_address(&env, &admin)?;
        if is_paused(&env) {
            return Err(ContractError::ContractPaused);
        }
        if get_admin(&env)? != admin {
            return Err(ContractError::NotAdmin);
        }
        if !remove_template(&env, &template_id) {
            return Err(ContractError::TemplateNotFound);
        }
        events::template_removed(&env, &admin, &template_id);
        Ok(())
    }

    /// Returns a registered proposal template by its ID.
    ///
    /// Read-only; does not require auth.
    ///
    /// # Errors
    /// - [`ContractError::TemplateNotFound`] if the template does not exist.
    pub fn get_template(env: Env, template_id: String) -> Result<ProposalTemplate, ContractError> {
        load_template(&env, &template_id)
    }

    /// Creates a proposal from a registered template, merging template defaults
    /// with caller-supplied overrides.
    ///
    /// For each field in `params`, if the value is `None` the template's default
    /// is used. If the template's default is also 0/empty for quorum/duration, the
    /// caller **must** supply a value or the call will fail.
    ///
    /// # Parameters
    /// - `proposer` — the address creating the proposal (must authorise).
    /// - `template_id` — ID of the template to use.
    /// - `params` — optional overrides for title, description, quorum, and duration.
    ///
    /// # Returns
    /// The numeric ID of the newly created proposal.
    ///
    /// # Errors
    /// Same as [`create_proposal`], plus:
    /// - [`ContractError::TemplateNotFound`] if the template does not exist.
    /// - [`ContractError::InvalidQuorum`] if no quorum is available from params or template.
    /// - [`ContractError::InvalidDuration`] if no duration is available from params or template.
    pub fn create_proposal_from_template(
        env: Env,
        proposer: Address,
        template_id: String,
        params: TemplateProposalParams,
    ) -> Result<u64, ContractError> {
        // Load the template first (before auth checks on proposer, since
        // template loading is read-only).
        let template = load_template(&env, &template_id)?;

        // Resolve effective values: params override > template default.
        let title = params.title.unwrap_or_else(|| template.title.clone());
        let description = params.description.unwrap_or_else(|| template.description.clone());

        let quorum = match params.quorum {
            Some(q) => q,
            None => {
                if template.quorum > 0 {
                    template.quorum
                } else {
                    return Err(ContractError::InvalidQuorum);
                }
            }
        };

        let duration = match params.duration {
            Some(d) => d,
            None => {
                if template.duration > 0 {
                    template.duration
                } else {
                    return Err(ContractError::InvalidDuration);
                }
            }
        };

        // Delegate to the existing create_proposal_internal for all validation.
        let id = Self::create_proposal_internal(
            env,
            proposer.clone(),
            title,
            description,
            quorum,
            duration,
            ProposalType::Standard,
        )?;

        events::proposal_from_template(&env, id, &proposer, &template_id);
        Ok(id)
    }

}
