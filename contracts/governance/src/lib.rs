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
pub mod test_helpers;
#[cfg(test)]
mod test_delegation;
#[cfg(test)]
mod test_event_snapshots;
#[cfg(test)]
mod test_string_boundaries;
#[cfg(test)]
mod test_already_voted_regression;
#[cfg(test)]
mod test_factories;
#[cfg(test)]
mod test_migration;

use soroban_sdk::{contract, contractclient, contractimpl, token, Address, Env, String, Vec};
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
};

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

fn quorum_is_met(total_votes: i128, quorum: i128, votes_yes: i128, votes_no: i128) -> bool {
    total_votes >= quorum && votes_yes > votes_no
}

/// Minimum admin transfer window in seconds (5 minutes).
///
/// Stellar ledger timestamps can drift by up to ±12 seconds.  An acceptance
/// window shorter than this constant could expire unexpectedly due to clock
/// skew.  Enforced by [`GovernanceContract::propose_admin_transfer`].
const MIN_TRANSFER_WINDOW: u64 = 300;

// SEC-004: Stellar null/zero address used as the sentinel for invalid inputs.
const ZERO_ADDRESS: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

// SEC-003: Maximum buffer size for byte-level string validation (matches MAX_DESC_LEN).
const MAX_VALIDATE_BUF: usize = 1024;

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
    /// # Errors
    /// - [`ContractError::InvalidAddress`] if `proposer` is the zero address.
    /// - [`ContractError::InvalidTitle`] if `title` is empty or exceeds 256 characters.
    /// - [`ContractError::InvalidDescription`] if `description` is empty or exceeds 4096 characters.
    /// - [`ContractError::InvalidQuorum`] if `quorum` is zero or negative.
    /// - [`ContractError::QuorumExceedsSupply`] if `quorum` exceeds the total token supply.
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
        // Snapshot: capture the voter's own balance at vote time.
        let own_weight = match get_voter_snapshot(&env, proposal_id, &voter) {
            Some(w) => w,
            None => {
                let live = token_client.balance(&voter);
                save_voter_snapshot(&env, proposal_id, &voter, live);
                live
            }
        };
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
        let mut proposal = load_proposal(&env, proposal_id)?;
        if proposal.state != ProposalState::Passed {
            return Err(ContractError::ProposalNotPassed);
        }
        if env.ledger().timestamp() < proposal.execute_after {
            return Err(ContractError::TimelockNotExpired);
        }

        // Apply parameter changes if this is a ParameterChange proposal
        if let ProposalType::ParameterChange { key, value } = &proposal.proposal_type {
            Self::apply_parameter_change(&env, key, *value)?;
        }

        proposal.state = ProposalState::Executed;
        save_proposal(&env, &proposal);
        events::proposal_executed(&env, proposal_id);
        Ok(())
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
        let mut proposal = load_proposal(&env, proposal_id)?;
        if proposal.state != ProposalState::Active {
            return Err(ContractError::ProposalNotActive);
        }
        proposal.state = ProposalState::Cancelled;
        save_proposal(&env, &proposal);
        decrement_active_proposals(&env);
        events::proposal_cancelled(&env, proposal_id);
        Ok(())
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
        // SEC-004: