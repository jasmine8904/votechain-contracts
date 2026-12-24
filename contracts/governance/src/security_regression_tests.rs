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

//! Security regression tests (issue #87).
//!
//! One block per vulnerability documented in `docs/security/`. Each test must
//! fail if the corresponding fix is reverted.

use crate::test_helpers::{create_test_proposal, setup_env};
use crate::types::{ContractError, Vote};
use crate::{GovernanceContract, GovernanceContractClient};
use soroban_sdk::{testutils::Address as _, Address, Env};
use votechain_token::TokenContractClient;

// ── Test-only token doubles ──────────────────────────────────────────────────

mod spoof {
    use soroban_sdk::{contract, contractimpl, Address, Env};

    /// SEC-008: a spoofed token that reports an enormous balance for everyone.
    #[contract]
    pub struct SpoofToken;

    #[contractimpl]
    impl SpoofToken {
        pub fn balance(_env: Env, _id: Address) -> i128 {
            1_000_000_000
        }
    }
}
use spoof::{SpoofToken, SpoofTokenClient};

mod reentrant {
    use crate::types::Vote;
    use crate::GovernanceContractClient;
    use soroban_sdk::{contract, contractimpl, contracttype, Address, Env};

    #[contracttype]
    pub enum ReentrantKey {
        Gov,
        Proposal,
    }

    /// SEC-010: a malicious token whose `balance` and `transfer` hooks try to
    /// re-enter `GovernanceContract::cast_vote`.
    #[contract]
    pub struct ReentrantToken;

    #[contractimpl]
    impl ReentrantToken {
        pub fn setup(env: Env, gov: Address, proposal_id: u64) {
            env.storage().instance().set(&ReentrantKey::Gov, &gov);
            env.storage().instance().set(&ReentrantKey::Proposal, &proposal_id);
        }

        pub fn balance(env: Env, id: Address) -> i128 {
            Self::reenter(&env, &id);
            1_000
        }

        pub fn transfer(env: Env, from: Address, _to: Address, _amount: i128) {
            Self::reenter(&env, &from);
        }

        fn reenter(env: &Env, voter: &Address) {
            let gov: Option<Address> = env.storage().instance().get(&ReentrantKey::Gov);
            let pid: Option<u64> = env.storage().instance().get(&ReentrantKey::Proposal);
            if let (Some(gov), Some(pid)) = (gov, pid) {
                GovernanceContractClient::new(env, &gov).cast_vote(voter, &pid, &Vote::Yes, &None);
            }
        }
    }
}
use reentrant::{ReentrantToken, ReentrantTokenClient};

mod counting {
    use soroban_sdk::{contract, contractimpl, contracttype, Address, Env};

    #[contracttype]
    pub enum CountingKey {
        Calls,
        Balance,
    }

    /// SEC-008: a token double that counts how many times `balance` is called
    /// and can be configured to report an arbitrary (possibly negative) balance.
    #[contract]
    pub struct CountingToken;

    #[contractimpl]
    impl CountingToken {
        pub fn set_balance(env: Env, amount: i128) {
            env.storage().instance().set(&CountingKey::Balance, &amount);
        }

        pub fn balance_calls(env: Env) -> u32 {
            env.storage().instance().get(&CountingKey::Calls).unwrap_or(0)
        }

        pub fn balance(env: Env, _id: Address) -> i128 {
            let calls: u32 = env.storage().instance().get(&CountingKey::Calls).unwrap_or(0);
            env.storage().instance().set(&CountingKey::Calls, &(calls + 1));
            env.storage().instance().get(&CountingKey::Balance).unwrap_or(0)
        }
    }
}
use counting::{CountingToken, CountingTokenClient};

// ── SEC-008: token balance fetch ─────────────────────────────────────────────

/// SEC-008: vote weight is read from the configured token contract, not from
/// a spoofed token contract holding an inflated balance.
#[test]
fn sec_008_balance_read_from_configured_token_not_spoof() {
    let t = setup_env();
    let spoof_id = t.env.register(SpoofToken, ());
    let spoof = SpoofTokenClient::new(&t.env, &spoof_id);

    let voter = Address::generate(&t.env);
    TokenContractClient::new(&t.env, &t.token_id).mint(&t.admin, &voter, &42);
    assert_eq!(spoof.balance(&voter), 1_000_000_000);

    let pid = create_test_proposal(&t, &t.admin);
    t.client.cast_vote(&voter, &pid, &Vote::Yes, &None);

    assert_eq!(t.client.get_vote(&pid, &voter).unwrap().weight, 42);
    assert_eq!(t.client.get_proposal(&pid).votes_yes, 42);
}

/// SEC-008: a voter with zero balance in the real token cannot vote, even if a
/// spoofed token would report a large balance for them.
#[test]
fn sec_008_spoofed_balance_does_not_grant_voting_power() {
    let t = setup_env();
    t.env.register(SpoofToken, ());
    let voter = Address::generate(&t.env);
    let pid = create_test_proposal(&t, &t.admin);

    let res = t.client.try_cast_vote(&voter, &pid, &Vote::Yes, &None);
    assert_eq!(res, Err(Ok(ContractError::NoVotingPower)));
}

/// SEC-008 / SEC-009: re-initialising to point at a spoofed token is rejected,
/// so the stored voting token cannot be swapped.
#[test]
fn sec_008_cannot_swap_voting_token_to_spoof() {
    let t = setup_env();
    let spoof_id = t.env.register(SpoofToken, ());
    let res = t.client.try_initialize(
        &t.admin, &spoof_id, &0_i128, &0_u64, &60_u64, &2_592_000_u64, &false, &0_u64, &0_u64,
    );
    assert_eq!(res, Err(Ok(ContractError::AlreadyInitialized)));

    let voter = Address::generate(&t.env);
    let pid = create_test_proposal(&t, &t.admin);
    assert_eq!(
        t.client.try_cast_vote(&voter, &pid, &Vote::Yes, &None),
        Err(Ok(ContractError::NoVotingPower))
    );
}

/// SEC-008 (#632): the voter's balance is fetched exactly once per `cast_vote`,
/// so a token cannot be probed repeatedly or return different values across
/// calls within a single vote.
#[test]
fn sec_008_balance_fetched_exactly_once_per_cast_vote() {
    let env = Env::default();
    env.mock_all_auths();

    let gov_id = env.register(GovernanceContract, ());
    let gov = GovernanceContractClient::new(&env, &gov_id);
    let tok_id = env.register(CountingToken, ());
    let tok = CountingTokenClient::new(&env, &tok_id);

    let admin = Address::generate(&env);
    gov.initialize(
        &admin, &tok_id, &0_i128, &0_u64, &60_u64, &2_592_000_u64, &false, &0_u64, &0_u64, &0_u32,
    );
    let pid = gov.create_proposal(
        &admin,
        &soroban_sdk::String::from_str(&env, "Balance fetch"),
        &soroban_sdk::String::from_str(&env, "SEC-008"),
        &100,
        &3600,
    );

    tok.set_balance(&500);
    let voter = Address::generate(&env);
    gov.cast_vote(&voter, &pid, &Vote::Yes, &None);

    assert_eq!(
        tok.balance_calls(),
        1,
        "balance must be fetched exactly once per cast_vote"
    );
    assert_eq!(gov.get_vote(&pid, &voter).unwrap().weight, 500);
    assert_eq!(gov.get_proposal(&pid).votes_yes, 500);
}

/// SEC-008 (#632): a token reporting a negative balance must not grant voting
/// power; the vote is rejected with `NoVotingPower`.
#[test]
fn sec_008_negative_balance_rejected() {
    let env = Env::default();
    env.mock_all_auths();

    let gov_id = env.register(GovernanceContract, ());
    let gov = GovernanceContractClient::new(&env, &gov_id);
    let tok_id = env.register(CountingToken, ());
    let tok = CountingTokenClient::new(&env, &tok_id);

    let admin = Address::generate(&env);
    gov.initialize(
        &admin, &tok_id, &0_i128, &0_u64, &60_u64, &2_592_000_u64, &false, &0_u64, &0_u64, &0_u32,
    );
    let pid = gov.create_proposal(
        &admin,
        &soroban_sdk::String::from_str(&env, "Negative balance"),
        &soroban_sdk::String::from_str(&env, "SEC-008"),
        &100,
        &3600,
    );

    tok.set_balance(&-1_000);
    let voter = Address::generate(&env);
    let res = gov.try_cast_vote(&voter, &pid, &Vote::Yes, &None);
    assert_eq!(res, Err(Ok(ContractError::NoVotingPower)));
    assert!(!gov.has_voted(&pid, &voter));
    assert_eq!(gov.get_proposal(&pid).votes_yes, 0);
}

/// SEC-008 (#632): the weight recorded in the voter's snapshot equals the
/// amount added to the proposal tally.
#[test]
fn sec_008_snapshot_weight_matches_tally_delta() {
    let t = setup_env();
    let voter = Address::generate(&t.env);
    TokenContractClient::new(&t.env, &t.token_id).mint(&t.admin, &voter, &321);

    let pid = create_test_proposal(&t, &t.admin);
    let before = t.client.get_proposal(&pid).votes_yes;
    t.client.cast_vote(&voter, &pid, &Vote::Yes, &None);

    let record = t.client.get_vote(&pid, &voter).unwrap();
    let after = t.client.get_proposal(&pid).votes_yes;
    assert_eq!(record.weight, 321);
    assert_eq!(after - before, record.weight);
}

/// SEC-008 (#632): a fee-on-transfer style token whose balance shrinks between
/// calls cannot inflate voting weight — the single fetched balance is used for
/// both the snapshot and the tally.
#[test]
fn sec_008_fee_on_transfer_token_cannot_inflate_weight() {
    let env = Env::default();
    env.mock_all_auths();

    let gov_id = env.register(GovernanceContract, ());
    let gov = GovernanceContractClient::new(&env, &gov_id);
    let tok_id = env.register(CountingToken, ());
    let tok = CountingTokenClient::new(&env, &tok_id);

    let admin = Address::generate(&env);
    gov.initialize(
        &admin, &tok_id, &0_i128, &0_u64, &60_u64, &2_592_000_u64, &false, &0_u64, &0_u64, &0_u32,
    );
    let pid = gov.create_proposal(
        &admin,
        &soroban_sdk::String::from_str(&env, "Fee on transfer"),
        &soroban_sdk::String::from_str(&env, "SEC-008"),
        &100,
        &3600,
    );

    tok.set_balance(&1_000);
    let voter = Address::generate(&env);
    gov.cast_vote(&voter, &pid, &Vote::Yes, &None);

    // Only one balance read happened, so the tally cannot exceed the snapshot.
    assert_eq!(tok.balance_calls(), 1);
    let record = gov.get_vote(&pid, &voter).unwrap();
    assert_eq!(record.weight, 1_000);
    assert_eq!(gov.get_proposal(&pid).votes_yes, record.weight);
}

// ── SEC-011: flash-loan / token-recycling resistance (#633) ──────────────────

/// SEC-011 (#633): the accepted mitigation is a per-voter snapshot taken at
/// vote time. Tokens transferred to a second address after the first address
/// votes cannot be recycled into a second vote: the second voter's snapshot is
/// zero, so the vote is rejected with `NoVotingPower`.
#[test]
fn sec_011_flash_loan_token_recycling_blocked_by_snapshot() {
    let t = setup_env();
    let attacker_a = Address::generate(&t.env);
    let attacker_b = Address::generate(&t.env);

    TokenContractClient::new(&t.env, &t.token_id).mint(&t.admin, &attacker_a, &1_000);
    let pid = create_test_proposal(&t, &t.admin);

    // A votes with the borrowed balance.
    t.client.cast_vote(&attacker_a, &pid, &Vote::Yes, &None);
    assert_eq!(t.client.get_vote(&pid, &attacker_a).unwrap().weight, 1_000);

    // Tokens are moved to B within the same proposal window.
    TokenContractClient::new(&t.env, &t.token_id).transfer(
        &attacker_a,
        &attacker_b,
        &1_000,
    );

    // B has a live balance, but the snapshot-based mitigation rejects the vote.
    let res = t.client.try_cast_vote(&attacker_b, &pid, &Vote::Yes, &None);
    assert_eq!(res, Err(Ok(ContractError::NoVotingPower)));
    assert!(!t.client.has_voted(&pid, &attacker_b));
    assert_eq!(t.client.get_proposal(&pid).votes_yes, 1_000);
}

/// SEC-011 (#633): the same address cannot vote twice in the same transaction
/// (or at all) — `has_voted` blocks the second attempt.
#[test]
fn sec_011_same_transaction_double_vote_blocked() {
    let t = setup_env();
    let voter = Address::generate(&t.env);
    TokenContractClient::new(&t.env, &t.token_id).mint(&t.admin, &voter, &250);
    let pid = create_test_proposal(&t, &t.admin);

    t.client.cast_vote(&voter, &pid, &Vote::Yes, &None);
    assert!(t.client.has_voted(&pid, &voter));

    let res = t.client.try_cast_vote(&voter, &pid, &Vote::Yes, &None);
    assert_eq!(res, Err(Ok(ContractError::AlreadyVoted)));
    assert_eq!(t.client.get_proposal(&pid).votes_yes, 250);
}

// ── SEC-009: re-initialisation guard ─────────────────────────────────────────

fn sec_009_try_reinit(caller_is_admin: bool) {
    let t = setup_env();
    let caller = if caller_is_admin {
        t.admin.clone()
    } else {
        Address::generate(&t.env)
    };
    let new_token = Address::generate(&t.env);
    let res = t.client.try_initialize(
        &caller, &new_token, &1_i128, &10_u64, &1_u64, &10_u64, &true, &5_u64, &3_u64,
    );
    assert_eq!(res, Err(Ok(ContractError::AlreadyInitialized)));

    // State is untouched: the original token still drives voting weight.
    let voter = Address::generate(&t.env);
    TokenContractClient::new(&t.env, &t.token_id).mint(&t.admin, &voter, &7);
    let pid = create_test_proposal(&t, &t.admin);
    t.client.cast_vote(&voter, &pid, &Vote::Yes, &None);
    assert_eq!(t.client.get_vote(&pid, &voter).unwrap().weight, 7);
}

/// SEC-009: re-initialisation by the original admin reverts with
/// `AlreadyInitialized` and leaves configuration unchanged.
#[test]
fn sec_009_reinit_by_admin_reverts() {
    sec_009_try_reinit(true);
}

/// SEC-009: re-initialisation by any other address reverts with
/// `AlreadyInitialized` and leaves configuration unchanged.
#[test]
fn sec_009_reinit_by_attacker_reverts() {
    sec_009_try_reinit(false);
}

/// SEC-009: repeated re-initialisation attempts all revert.
#[test]
fn sec_009_repeated_reinit_attempts_revert() {
    let t = setup_env();
    for _ in 0..3 {
        let attacker = Address::generate(&t.env);
        let res = t.client.try_initialize(
            &attacker, &t.token_id, &0_i128, &0_u64, &60_u64, &2_592_000_u64, &false, &0_u64,
            &0_u64,
        );
        assert_eq!(res, Err(Ok(ContractError::AlreadyInitialized)));
    }
}

// ── SEC-010: reentrancy in cast_vote ─────────────────────────────────────────

fn sec_010_setup() -> (Env, GovernanceContractClient<'static>, ReentrantTokenClient<'static>, u64) {
    let env = Env::default();
    // Allow non-root auth so any failure is caused by re-entry, not by auth.
    env.mock_all_auths_allowing_non_root_auth();

    let gov_id = env.register(GovernanceContract, ());
    let gov = GovernanceContractClient::new(&env, &gov_id);
    let tok_id = env.register(ReentrantToken, ());
    let tok = ReentrantTokenClient::new(&env, &tok_id);

    let admin = Address::generate(&env);
    gov.initialize(
        &admin, &tok_id, &0_i128, &0_u64, &60_u64, &2_592_000_u64, &false, &0_u64, &0_u64, &0_u32,
    );
    let pid = gov.create_proposal(
        &admin,
        &soroban_sdk::String::from_str(&env, "Reentrancy"),
        &soroban_sdk::String::from_str(&env, "SEC-010"),
        &100,
        &3600,
    );
    tok.setup(&gov_id, &pid);
    (env, gov, tok, pid)
}

/// SEC-010: a token that re-enters `cast_vote` while governance fetches the
/// voter's balance must cause the whole vote to revert, with no tally change.
#[test]
fn sec_010_reentrant_cast_vote_from_token_hook_reverts() {
    let (env, gov, _tok, pid) = sec_010_setup();
    let voter = Address::generate(&env);

    assert!(gov.try_cast_vote(&voter, &pid, &Vote::Yes, &None).is_err());

    assert!(!gov.has_voted(&pid, &voter));
    let p = gov.get_proposal(&pid);
    assert_eq!(p.votes_yes, 0);
    assert_eq!(p.votes_no, 0);
    assert_eq!(p.votes_abstain, 0);
}

/// SEC-010: a token `transfer` hook that calls back into `cast_vote` must not
/// be able to record a vote.
#[test]
fn sec_010_reentrant_cast_vote_from_transfer_hook_reverts() {
    let (env, gov, tok, pid) = sec_010_setup();
    let voter = Address::generate(&env);
    let to = Address::generate(&env);

    // The transfer hook calls cast_vote, which in turn calls back into the
    // token's balance() — a re-entry into the token contract the host rejects.
    assert!(tok.try_transfer(&voter, &to, &1).is_err());
    assert!(!gov.has_voted(&pid, &voter));
    assert_eq!(gov.get_proposal(&pid).votes_yes, 0);
}

// ── SEC-009: network isolation — voting token immutability (#322) ─────────────

/// #322: Verifies that the `VotingToken` address cannot be changed after
/// initialisation.  The test:
///
/// 1. Deploys two token contracts and initialises governance with the first.
/// 2. Records the voting token via `get_config`.
/// 3. Attempts to re-initialise with the second token (different address).
/// 4. Confirms the call reverts with `AlreadyInitialized`.
/// 5. Confirms `get_config` still reports the original voting token.
/// 6. Confirms voting weight is still derived from the original token, not
///    the second token — i.e. the contract is isolated from the re-init attempt.
#[test]
fn sec_009_network_isolation_voting_token_immutable() {
    let t = setup_env();

    // Deploy a second token that we will try (and fail) to swap in.
    let alt_token_id = t.env.register(votechain_token::TokenContract, ());
    let alt_token = votechain_token::TokenContractClient::new(&t.env, &alt_token_id);
    let alt_admin = Address::generate(&t.env);
    alt_token.initialize(&alt_admin, &10_000_000);

    // Record the original voting token address.
    let original_config = t.client.get_config().unwrap();
    let original_token = original_config.voting_token;
    assert_eq!(original_token, t.token_id);

    // Attempt re-initialisation with the alternative token — must fail.
    let res = t.client.try_initialize(
        &t.admin,
        &alt_token_id,
        &0_i128,
        &0_u64,
        &60_u64,
        &2_592_000_u64,
        &false,
        &0_u64,
        &0_u64,
    );
    assert_eq!(res, Err(Ok(ContractError::AlreadyInitialized)));

    // The voting token address must be unchanged.
    let config_after = t.client.get_config().unwrap();
    assert_eq!(
        config_after.voting_token, original_token,
        "VotingToken must not change after a failed re-init attempt"
    );

    // Voting weight must still come from the original token.
    // Mint tokens on the original token → vote should succeed with that weight.
    // Mint tokens on the alt token → they must not grant voting power.
    let voter = Address::generate(&t.env);
    TokenContractClient::new(&t.env, &t.token_id).mint(&t.admin, &voter, &100);
    alt_token.mint(&alt_admin, &voter, &999_999);

    let pid = create_test_proposal(&t, &t.admin);
    t.client.cast_vote(&voter, &pid, &Vote::Yes, &None);

    let vote_record = t.client.get_vote(&pid, &voter).unwrap();
    assert_eq!(
        vote_record.weight, 100,
        "vote weight must be 100 (original token balance), not 999_999 (alt token)"
    );
    assert_eq!(t.client.get_proposal(&pid).votes_yes, 100);
}

/// #322: Verifies that multiple re-initialisation attempts with different
/// parameters (token, admin, durations) all fail and leave the original
/// configuration completely untouched.
#[test]
fn sec_009_network_isolation_repeated_reinit_preserves_config() {
    let t = setup_env();
    let original_config = t.client.get_config().unwrap();

    let alt_token = Address::generate(&t.env);
    let alt_admin = Address::generate(&t.env);

    // Three attempts with varying parameters.
    for i in 0..3 {
        let res = t.client.try_initialize(
            &alt_admin,
            &alt_token,
            &(1_000_000_i128),
            &(3600_u64),
            &(120_u64),
            &(1_000_000_u64),
            &true,
            &(600_u64),
            &((i + 1) as u64),
        );
        assert_eq!(res, Err(Ok(ContractError::AlreadyInitialized)));
    }

    // Every config field must be unchanged.
    let config_after = t.client.get_config().unwrap();
    assert_eq!(config_after.admin, original_config.admin);
    assert_eq!(config_after.voting_token, original_config.voting_token);
    assert_eq!(
        config_after.min_proposal_balance,
        original_config.min_proposal_balance
    );
    assert_eq!(
        config_after.proposal_cooldown,
        original_config.proposal_cooldown
    );
    assert_eq!(
        config_after.restrict_admin_vote,
        original_config.restrict_admin_vote
    );
    assert_eq!(
        config_after.timelock_duration,
        original_config.timelock_duration
    );
    assert_eq!(config_after.min_duration, original_config.min_duration);
    assert_eq!(config_after.max_duration, original_config.max_duration);
}

// ── #652: restrict_admin_vote toggle ─────────────────────────────────────────

/// #652: with `restrict_admin_vote` enabled, the admin cannot vote on a
/// proposal they created themselves.
#[test]
fn restrict_admin_vote_on_blocks_admin_on_own_proposal() {
    let t = setup_env();
    t.client.set_restrict_admin_vote(&true);
    assert!(t.client.get_config().unwrap().restrict_admin_vote);

    TokenContractClient::new(&t.env, &t.token_id).mint(&t.admin, &t.admin, &50);
    let pid = create_test_proposal(&t, &t.admin);

    let res = t.client.try_cast_vote(&t.admin, &pid, &Vote::Yes, &None);
    assert_eq!(res, Err(Ok(ContractError::AdminVoteRestricted)));

    assert!(!t.client.has_voted(&pid, &t.admin));
    assert!(t.client.get_vote(&pid, &t.admin).is_none());
    let p = t.client.get_proposal(&pid);
    assert_eq!(p.votes_yes, 0);
    assert_eq!(p.votes_no, 0);
    assert_eq!(p.votes_abstain, 0);
}

/// #652: with `restrict_admin_vote` disabled, the admin may vote on their own
/// proposal and the vote record is stored.
#[test]
fn restrict_admin_vote_off_allows_admin_on_own_proposal() {
    let t = setup_env();
    t.client.set_restrict_admin_vote(&false);
    assert!(!t.client.get_config().unwrap().restrict_admin_vote);

    TokenContractClient::new(&t.env, &t.token_id).mint(&t.admin, &t.admin, &50);
    let pid = create_test_proposal(&t, &t.admin);

    t.client.cast_vote(&t.admin, &pid, &Vote::Yes, &None);

    let record = t.client.get_vote(&pid, &t.admin).unwrap();
    assert_eq!(record.weight, 50);
    assert!(t.client.has_voted(&pid, &t.admin));
    assert_eq!(t.client.get_proposal(&pid).votes_yes, 50);
}

/// #652: with `restrict_admin_vote` enabled, a non-admin voter can still vote
/// on a proposal created by the admin.
#[test]
fn restrict_admin_vote_on_allows_non_admin_on_admin_proposal() {
    let t = setup_env();
    t.client.set_restrict_admin_vote(&true);
    assert!(t.client.get_config().unwrap().restrict_admin_vote);

    let voter = Address::generate(&t.env);
    TokenContractClient::new(&t.env, &t.token_id).mint(&t.admin, &voter, &75);
    let pid = create_test_proposal(&t, &t.admin);

    t.client.cast_vote(&voter, &pid, &Vote::Yes, &None);

    let record = t.client.get_vote(&pid, &voter).unwrap();
    assert_eq!(record.weight, 75);
    assert!(t.client.has_voted(&pid, &voter));
    assert_eq!(t.client.get_proposal(&pid).votes_yes, 75);
}

// ── #653: zero / sentinel address rejection on all entrypoints ───────────────

/// #653: The Stellar sentinel address (all-zero StrKey) must be rejected with
/// `InvalidAddress` by every address-taking entrypoint, and no state may
/// mutate as a result of the rejected call.
#[test]
fn issue_653_sentinel_address_rejected_on_all_entrypoints() {
    let sentinel = Address::from_str(
        &Env::default(),
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    );

    // ── initialize ───────────────────────────────────────────────────────────
    {
        let env = Env::default();
        env.mock_all_auths();
        let gov_id = env.register(GovernanceContract, ());
        let gov = GovernanceContractClient::new(&env, &gov_id);
        let token_id = env.register(votechain_token::TokenContract, ());
        let admin = Address::generate(&env);

        let res = gov.try_initialize(
            &sentinel, &token_id, &0_i128, &0_u64, &60_u64, &2_592_000_u64, &false, &0_u64,
            &0_u64, &0_u32,
        );
        assert_eq!(res, Err(Ok(ContractError::InvalidAddress)));
        assert_eq!(gov.try_get_config(), Err(Ok(ContractError::NotInitialized)));

        // Sentinel as the voting token is rejected too.
        let res = gov.try_initialize(
            &admin, &sentinel, &0_i128, &0_u64, &60_u64, &2_592_000_u64, &false, &0_u64, &0_u64,
            &0_u32,
        );
        assert_eq!(res, Err(Ok(ContractError::InvalidAddress)));
        assert_eq!(gov.try_get_config(), Err(Ok(ContractError::NotInitialized)));
    }

    // ── create_proposal / cast_vote / execute / transfer_admin ───────────────
    let t = setup_env();
    let config_before = t.client.get_config().unwrap();
    let pid = create_test_proposal(&t, &t.admin);
    let proposal_before = t.client.get_proposal(&pid);
    let voter = Address::generate(&t.env);
    TokenContractClient::new(&t.env, &t.token_id).mint(&t.admin, &voter, &100);

    // create_proposal with sentinel proposer.
    let res = t.client.try_create_proposal(
        &sentinel,
        &soroban_sdk::String::from_str(&t.env, "Sentinel"),
        &soroban_sdk::String::from_str(&t.env, "Sentinel proposer"),
        &100,
        &3600,
    );
    assert_eq!(res, Err(Ok(ContractError::InvalidAddress)));
    assert_eq!(t.client.get_proposal_count(), 1);

    // cast_vote with sentinel voter.
    let res = t.client.try_cast_vote(&sentinel, &pid, &Vote::Yes, &None);
    assert_eq!(res, Err(Ok(ContractError::InvalidAddress)));
    assert!(!t.client.has_voted(&pid, &sentinel));
    assert_eq!(t.client.get_proposal(&pid).votes_yes, proposal_before.votes_yes);

    // execute with sentinel caller.
    let res = t.client.try_execute(&sentinel, &pid);
    assert_eq!(res, Err(Ok(ContractError::InvalidAddress)));
    assert_eq!(t.client.get_proposal(&pid).executed, proposal_before.executed);

    // transfer_admin with sentinel new admin.
    let res = t.client.try_transfer_admin(&t.admin, &sentinel);
    assert_eq!(res, Err(Ok(ContractError::InvalidAddress)));
    assert_eq!(t.client.get_config().unwrap().admin, config_before.admin);

    // Nothing else changed either.
    let config_after = t.client.get_config().unwrap();
    assert_eq!(config_after.voting_token, config_before.voting_token);
    assert_eq!(
        config_after.min_proposal_balance,
        config_before.min_proposal_balance
    );
    assert_eq!(
        config_after.proposal_cooldown,
        config_before.proposal_cooldown
    );
    assert_eq!(
        config_after.restrict_admin_vote,
        config_before.restrict_admin_vote
    );
    assert_eq!(
        config_after.timelock_duration,
        config_before.timelock_duration
    );
    assert_eq!(config_after.min_duration, config_before.min_duration);
    assert_eq!(config_after.max_duration, config_before.max_duration);
    assert_eq!(t.client.get_proposal_count(), 1);
    let proposal_after = t.client.get_proposal(&pid);
    assert_eq!(proposal_after.votes_yes, proposal_before.votes_yes);
    assert_eq!(proposal_after.votes_no, proposal_before.votes_no);
    assert_eq!(proposal_after.votes_abstain, proposal_before.votes_abstain);
    assert_eq!(proposal_after.executed, proposal_before.executed);
}

// ── SEC-014: multi-asset flash-loan boundary ─────────────────────────────────

/// SEC-014: multi-asset flash-loan safety boundary.
///
/// ADR-005 multi-asset voting is not yet implemented, so voting weight is
/// derived from a single configured token. The boundary that keeps the current
/// design safe against flash-loan attacks is that the voter's weight is
/// snapshotted synchronously inside `cast_vote` (via `get_voter_snapshot`) and
/// then frozen in the vote record. A balance change after the vote — such as
/// repaying a flash loan or transferring tokens away — cannot retroactively
/// alter the recorded weight or the proposal tally.
#[test]
fn sec_014_flash_loan_balance_change_after_vote_does_not_alter_weight() {
    let t = setup_env();
    let voter = Address::generate(&t.env);
    let token = TokenContractClient::new(&t.env, &t.token_id);

    // Simulate a flash loan: the voter holds a large balance only transiently.
    let borrowed = 1_000_000_i128;
    token.mint(&t.admin, &voter, &borrowed);
    assert_eq!(token.balance(&voter), borrowed);

    let pid = create_test_proposal(&t, &t.admin);
    t.client.cast_vote(&voter, &pid, &Vote::Yes, &None);

    // Weight is captured at vote time from the synchronous snapshot.
    let recorded = t.client.get_vote(&pid, &voter).unwrap();
    assert_eq!(recorded.weight, borrowed);
    assert_eq!(t.client.get_proposal(&pid).votes_yes, borrowed);

    // Repay the flash loan: the balance drops to zero after the vote.
    token.transfer(&voter, &t.admin, &borrowed);
    assert_eq!(token.balance(&voter), 0);

    // The already-recorded weight and tally must be unaffected by the
    // post-vote balance change.
    let after = t.client.get_vote(&pid, &voter).unwrap();
    assert_eq!(after.weight, borrowed);
    assert_eq!(t.client.get_proposal(&pid).votes_yes, borrowed);
}

/// SEC-014: a same-transaction borrow + vote + repay pattern cannot inflate
/// weight beyond the balance present at the moment `cast_vote` runs, because
/// the snapshot is taken synchronously within `cast_vote` and a voter can only
/// vote once per proposal.
#[test]
fn sec_014_same_tx_borrow_vote_repay_cannot_inflate_weight() {
    let t = setup_env();
    let voter = Address::generate(&t.env);
    let token = TokenContractClient::new(&t.env, &t.token_id);

    // Borrow a large amount within the same transaction.
    let borrowed = 500_000_i128;
    token.mint(&t.admin, &voter, &borrowed);

    let pid = create_test_proposal(&t, &t.admin);
    t.client.cast_vote(&voter, &pid, &Vote::Yes, &None);

    // Repay within the same transaction.
    token.transfer(&voter, &t.admin, &borrowed);

    // A second vote attempt (e.g. after re-borrowing) must be rejected, so the
    // weight cannot be accumulated across the borrow/repay cycle.
    let res = t.client.try_cast_vote(&voter, &pid, &Vote::Yes, &None);
    assert_eq!(res, Err(Ok(ContractError::AlreadyVoted)));

    // The tally reflects exactly the single snapshot taken during cast_vote.
    let recorded = t.client.get_vote(&pid, &voter).unwrap();
    assert_eq!(recorded.weight, borrowed);
    assert_eq!(t.client.get_proposal(&pid).votes_yes, borrowed);
}
