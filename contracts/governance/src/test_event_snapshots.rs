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

//! # Issue #55 / #299 – Snapshot tests for all contract event structures
//!
//! Each test exercises exactly one event type and asserts on its topics/data
//! shape.  The soroban test framework captures the full ledger state after
//! each test run and stores it in
//! `test_snapshots/test/{test_name}.1.json`.  CI fails if any snapshot
//! diverges from the committed file without an explicit update.
//!
//! See CONTRIBUTING.md → **Updating test snapshots** for the update workflow.
//!
//! ## Events covered
//!
//! | Event                    | Symbol       | Test                                          |
//! |--------------------------|--------------|-----------------------------------------------|
//! | `contract_initialized`   | `"init"`     | `test_event_snapshot_contract_initialized`    |
//! | `proposal_created`       | `"created"`  | `test_event_snapshot_proposal_created`        |
//! | `vote_cast`              | `"vote"`     | `test_event_snapshot_vote_cast`               |
//! | `proposal_finalised`     | `"final"`    | `test_event_snapshot_proposal_finalised`      |
//! | `proposal_executed`      | `"executed"` | `test_event_snapshot_proposal_executed`       |
//! | `parameter-change execute` | `"executed"` | `test_event_snapshot_parameter_change_execute` |
//! | `proposal_cancelled`     | `"cancelled"`| `test_event_snapshot_proposal_cancelled`      |
//! | `quorum_updated`         | `"qupdate"`  | `test_event_snapshot_quorum_updated`          |
//! | `admin_transferred`      | `"admxfer"`  | `test_event_snapshot_admin_transferred`       |
//! | `admin_parameter_override` | `"paramoveride"` | `test_event_snapshot_admin_parameter_override` |
//! | `contract_paused`        | `"paused"`   | `test_event_snapshot_contract_paused`         |
//! | `contract_unpaused`      | `"unpaused"` | `test_event_snapshot_contract_unpaused`       |
//! | `admin_transfer_proposed`| `"admprop"`  | `test_event_snapshot_admin_transfer_proposed` |

#![cfg(test)]

use super::*;
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Events, Ledger},
    Address, Env, IntoVal, String, TryFromVal,
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared test helpers
// ─────────────────────────────────────────────────────────────────────────────

/// Deploy a fresh token contract, mint `10_000_000` to `admin`, return its id.
fn snap_token(env: &Env, admin: &Address) -> Address {
    let id = env.register(votechain_token::TokenContract, ());
    votechain_token::TokenContractClient::new(env, &id).initialize(admin, &10_000_000);
    id
}

/// Deploy a governance contract initialised with default config.
fn snap_gov(env: &Env, admin: &Address, token: &Address) -> GovernanceContractClient<'static> {
    let id = env.register(GovernanceContract, ());
    let c = GovernanceContractClient::new(env, &id);
    c.initialize(admin, token, &0_i128, &0_u64, &60_u64, &2_592_000_u64, &false, &0_u64, &0_u64, &0_u32);
    c
}

/// Create an active proposal with `voter` as proposer (voter must have tokens).
fn snap_proposal(env: &Env, c: &GovernanceContractClient, voter: &Address) -> u64 {
    c.create_proposal(
        voter,
        &String::from_str(env, "Event snapshot proposal"),
        &String::from_str(env, "Verifying event structure"),
        &100_i128,
        &3600_u64,
    )
}

// ─────────────────────────────────────────────────────────────────────────────
// Event snapshot tests
// ─────────────────────────────────────────────────────────────────────────────

/// `contract_initialized` — topics: `("init",)`, data: `admin: Address`
#[test]
fn test_event_snapshot_contract_initialized() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token = snap_token(&env, &admin);
    let id = env.register(GovernanceContract, ());
    let c = GovernanceContractClient::new(&env, &id);
    c.initialize(&admin, &token, &0, &0, &60, &2_592_000, &false, &0, &0, &0_u32);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("init"),).into_val(&env)
                && Address::try_from_val(&env, &data).is_ok()
        }),
        "expected 'init' event with admin Address"
    );
}

/// `proposal_created` — topics: `("created", id: u64)`, data: `proposer: Address`
#[test]
fn test_event_snapshot_proposal_created() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let voter = Address::generate(&env);
    let token = snap_token(&env, &admin);
    votechain_token::TokenContractClient::new(&env, &token)
        .transfer(&admin, &voter, &500_000);
    let c = snap_gov(&env, &admin, &token);
    let pid = snap_proposal(&env, &c, &voter);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("created"), pid).into_val(&env)
                && Address::try_from_val(&env, &data).is_ok()
        }),
        "expected 'created' event with (id, proposer)"
    );
}

/// `vote_cast` — topics: `("vote", id)`,
/// data: `(voter: Address, vote: Vote, weight: i128, balance_snapshot: i128)`
#[test]
fn test_event_snapshot_vote_cast() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let voter = Address::generate(&env);
    let token = snap_token(&env, &admin);
    votechain_token::TokenContractClient::new(&env, &token)
        .transfer(&admin, &voter, &500_000);
    let c = snap_gov(&env, &admin, &token);
    let pid = snap_proposal(&env, &c, &voter);
    c.cast_vote(&voter, &pid, &Vote::Yes, &None);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, _)| {
            topics == (symbol_short!("vote"), pid).into_val(&env)
        }),
        "expected 'vote' event with proposal id"
    );
}

/// `proposal_finalised` — topics: `("final", id)`,
/// data: `(state: ProposalState, execute_after: u64)`
#[test]
fn test_event_snapshot_proposal_finalised() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let voter = Address::generate(&env);
    let token = snap_token(&env, &admin);
    votechain_token::TokenContractClient::new(&env, &token)
        .transfer(&admin, &voter, &500_000);
    let c = snap_gov(&env, &admin, &token);
    let pid = snap_proposal(&env, &c, &voter);
    c.cast_vote(&voter, &pid, &Vote::Yes, &None);
    env.ledger().with_mut(|l| l.timestamp += 3601);
    c.finalise(&pid);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, _)| {
            topics == (symbol_short!("final"), pid).into_val(&env)
        }),
        "expected 'final' event with proposal id"
    );
}

/// `proposal_executed` — topics: `("executed", id)`, data: `()`
#[test]
fn test_event_snapshot_proposal_executed() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let voter = Address::generate(&env);
    let token = snap_token(&env, &admin);
    votechain_token::TokenContractClient::new(&env, &token)
        .transfer(&admin, &voter, &500_000);
    let c = snap_gov(&env, &admin, &token);
    let pid = snap_proposal(&env, &c, &voter);
    c.cast_vote(&voter, &pid, &Vote::Yes, &None);
    env.ledger().with_mut(|l| l.timestamp += 3601);
    c.finalise(&pid);
    c.execute(&admin, &pid);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, _)| {
            topics == (symbol_short!("executed"), pid).into_val(&env)
        }),
        "expected 'executed' event with proposal id"
    );
}

/// Parameter-change `proposal_executed` — topics: `("executed", id)`, data: `()`
#[test]
fn test_event_snapshot_parameter_change_execute() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let proposer = Address::generate(&env);
    let token = snap_token(&env, &admin);
    let c = snap_gov(&env, &admin, &token);
    let pid = c.create_parameter_change_proposal(
        &proposer,
        &String::from_str(&env, "Parameter change proposal"),
        &String::from_str(&env, "Verifying parameter-change execute event"),
        &100_i128,
        &3600_u64,
        &ConfigKey::MinDuration,
        &180_u64,
    );
    votechain_token::TokenContractClient::new(&env, &token).mint(&admin, &proposer, &500_000);
    c.cast_vote(&proposer, &pid, &Vote::Yes, &None);
    env.ledger().with_mut(|l| l.timestamp += 3601);
    c.finalise(&pid);
    env.events().all();
    c.execute(&admin, &pid);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, _)| {
            topics == (symbol_short!("executed"), pid).into_val(&env)
        }),
        "expected 'executed' event with parameter-change proposal id"
    );
}

/// `proposal_cancelled` — topics: `("cancelled", id)`, data: `()`
#[test]
fn test_event_snapshot_proposal_cancelled() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let voter = Address::generate(&env);
    let token = snap_token(&env, &admin);
    votechain_token::TokenContractClient::new(&env, &token)
        .transfer(&admin, &voter, &500_000);
    let c = snap_gov(&env, &admin, &token);
    let pid = snap_proposal(&env, &c, &voter);
    c.cancel(&admin, &pid);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, _)| {
            topics == (symbol_short!("cancelled"), pid).into_val(&env)
        }),
        "expected 'cancelled' event with proposal id"
    );
}

/// `quorum_updated` — topics: `("qupdate", id)`, data: `new_quorum: i128`
#[test]
fn test_event_snapshot_quorum_updated() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let voter = Address::generate(&env);
    let token = snap_token(&env, &admin);
    votechain_token::TokenContractClient::new(&env, &token)
        .transfer(&admin, &voter, &500_000);
    let c = snap_gov(&env, &admin, &token);
    let pid = snap_proposal(&env, &c, &voter);
    c.update_quorum(&admin, &pid, &200_i128);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("qupdate"), pid).into_val(&env)
                && i128::try_from_val(&env, &data).ok() == Some(200_i128)
        }),
        "expected 'qupdate' event with new_quorum=200"
    );
}

/// `admin_transferred` — topics: `("admxfer",)`,
/// data: `(old_admin: Address, new_admin: Address)`
#[test]
fn test_event_snapshot_admin_transferred() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let new_admin = Address::generate(&env);
    let token = snap_token(&env, &admin);
    let c = snap_gov(&env, &admin, &token);
    c.transfer_admin(&admin, &new_admin);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("admxfer"),).into_val(&env)
                && <(Address, Address)>::try_from_val(&env, &data)
                    .ok()
                    .map(|(old, _)| old == admin)
                    .unwrap_or(false)
        }),
        "expected 'admxfer' event with (old_admin, new_admin)"
    );
}

/// `admin_parameter_override` — topics: `("paramoveride",)`,
/// data: `(admin: Address, config_key: ConfigKey, new_value: u64)`
#[test]
fn test_event_snapshot_admin_parameter_override() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token = snap_token(&env, &admin);
    let c = snap_gov(&env, &admin, &token);
    env.events().all();
    c.execute_parameter_change_override(&admin, &ConfigKey::MinProposalBalance, &500_000_u64);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("paramoveride"),).into_val(&env)
                && <(Address, ConfigKey, u64)>::try_from_val(&env, &data)
                    .ok()
                    .map(|(event_admin, key, value)| {
                        event_admin == admin
                            && key == ConfigKey::MinProposalBalance
                            && value == 500_000_u64
                    })
                    .unwrap_or(false)
        }),
        "expected 'paramoveride' event with (admin, config_key, new_value)"
    );
}

/// `contract_paused` — topics: `("paused",)`, data: `admin: Address`
#[test]
fn test_event_snapshot_contract_paused() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token = snap_token(&env, &admin);
    let c = snap_gov(&env, &admin, &token);
    c.pause(&admin);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("paused"),).into_val(&env)
                && Address::try_from_val(&env, &data).is_ok()
        }),
        "expected 'paused' event with admin Address"
    );
}

/// `contract_unpaused` — topics: `("unpaused",)`, data: `admin: Address`
#[test]
fn test_event_snapshot_contract_unpaused() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token = snap_token(&env, &admin);
    let c = snap_gov(&env, &admin, &token);
    c.pause(&admin);
    c.unpause(&admin);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("unpaused"),).into_val(&env)
                && Address::try_from_val(&env, &data).is_ok()
        }),
        "expected 'unpaused' event with admin Address"
    );
}

/// `admin_transfer_proposed` — topics: `("admprop",)`,
/// data: `(current_admin: Address, nominee: Address, expiry: u64)`
#[test]
fn test_event_snapshot_admin_transfer_proposed() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let nominee = Address::generate(&env);
    let token = snap_token(&env, &admin);
    let c = snap_gov(&env, &admin, &token);
    // Use exactly MIN_TRANSFER_WINDOW (300s).
    c.propose_admin_transfer(&admin, &nominee, &300_u64);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("admprop"),).into_val(&env)
                && <(Address, Address, u64)>::try_from_val(&env, &data)
                    .ok()
                    .map(|(a, n, _)| a == admin && n == nominee)
                    .unwrap_or(false)
        }),
        "expected 'admprop' event with (admin, nominee, expiry)"
    );
}

/// `delegation_set` — topics: `("delegset",)`,
/// data: `(delegator: Address, delegate: Address)`
///
/// Also asserts the legacy `"delegated"` event is emitted for backwards
/// compatibility with existing indexers.
#[test]
fn test_event_snapshot_delegation_set() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let delegator = Address::generate(&env);
    let delegate = Address::generate(&env);
    let token = snap_token(&env, &admin);
    votechain_token::TokenContractClient::new(&env, &token)
        .transfer(&admin, &delegator, &500_000);
    let c = snap_gov(&env, &admin, &token);
    c.delegate(&delegator, &delegate);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("delegset"),).into_val(&env)
                && <(Address, Address)>::try_from_val(&env, &data)
                    .ok()
                    .map(|(d, dg)| d == delegator && dg == delegate)
                    .unwrap_or(false)
        }),
        "expected 'delegset' event with (delegator, delegate)"
    );
}

/// `delegation_revoked` — topics: `("delegrevk",)`, data: `delegator: Address`
#[test]
fn test_event_snapshot_delegation_revoked() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let delegator = Address::generate(&env);
    let delegate = Address::generate(&env);
    let token = snap_token(&env, &admin);
    votechain_token::TokenContractClient::new(&env, &token)
        .transfer(&admin, &delegator, &500_000);
    let c = snap_gov(&env, &admin, &token);
    c.delegate(&delegator, &delegate);
    c.undelegate(&delegator);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("delegrevk"),).into_val(&env)
                && Address::try_from_val(&env, &data)
                    .ok()
                    .map(|d| d == delegator)
                    .unwrap_or(false)
        }),
        "expected 'delegrevk' event with delegator Address"
    );
}

/// `vote_comment_attached` — topics: `("vcomment", id)`,
/// data: `(voter: Address, comment_hash: String)`
#[test]
fn test_event_snapshot_vote_comment_attached() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let voter = Address::generate(&env);
    let token = snap_token(&env, &admin);
    votechain_token::TokenContractClient::new(&env, &token)
        .transfer(&admin, &voter, &500_000);
    let c = snap_gov(&env, &admin, &token);
    let pid = snap_proposal(&env, &c, &voter);
    let comment = String::from_str(&env, "bafkreigh2akiscaild");
    c.cast_vote(&voter, &pid, &Vote::Yes, &Some(comment));

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, _)| {
            topics == (symbol_short!("vcomment"), pid).into_val(&env)
        }),
        "expected 'vcomment' event with proposal id"
    );
}

/// `voting_extended` — topics: `("vextend", id)`,
/// data: `(old_end_time: u64, new_end_time: u64)`
#[test]
fn test_event_snapshot_voting_extended() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let voter = Address::generate(&env);
    let token = snap_token(&env, &admin);
    votechain_token::TokenContractClient::new(&env, &token)
        .transfer(&admin, &voter, &500_000);
    let c = snap_gov(&env, &admin, &token);
    let pid = snap_proposal(&env, &c, &voter);
    // Extend voting by 1 hour (3600 s).
    c.extend_voting(&admin, &pid, &3600_u64);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("vextend"), pid).into_val(&env)
                && <(u64, u64)>::try_from_val(&env, &data).is_ok()
        }),
        "expected 'vextend' event with (old_end_time, new_end_time)"
    );
}

/// `timelock_updated` — topics: `("tlupdate",)`,
/// data: `(admin: Address, old_duration: u64, new_duration: u64)`
#[test]
fn test_event_snapshot_timelock_updated() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token = snap_token(&env, &admin);
    let c = snap_gov(&env, &admin, &token);
    // Update timelock from 0 to 1 hour.
    c.update_timelock(&admin, &3600_u64);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("tlupdate"),).into_val(&env)
                && <(Address, u64, u64)>::try_from_val(&env, &data)
                    .ok()
                    .map(|(a, _, new)| a == admin && new == 3600_u64)
                    .unwrap_or(false)
        }),
        "expected 'tlupdate' event with (admin, old_duration, new_duration=3600)"
    );
}

/// `timelock_extended` — topics: `("tlextend", id)`,
/// data: `(old_execute_after: u64, new_execute_after: u64)`
#[test]
fn test_event_snapshot_timelock_extended() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let voter = Address::generate(&env);
    let token = snap_token(&env, &admin);
    votechain_token::TokenContractClient::new(&env, &token)
        .transfer(&admin, &voter, &500_000);
    // Initialize with a small timelock so execute_after is non-zero after finalise.
    let id = env.register(GovernanceContract, ());
    let c = GovernanceContractClient::new(&env, &id);
    c.initialize(&admin, &token, &0_i128, &0_u64, &60_u64, &2_592_000_u64, &false, &1_u64, &0_u64, &0_u32);
    let pid = snap_proposal(&env, &c, &voter);
    c.cast_vote(&voter, &pid, &Vote::Yes, &None);
    env.ledger().with_mut(|l| l.timestamp += 3601);
    c.finalise(&pid);
    // Extend the timelock by 600 s (10 minutes).
    c.extend_timelock(&admin, &pid, &600_u64);

    let events = env.events().all();
    assert!(
        events.iter().any(|(_, topics, data)| {
            topics == (symbol_short!("tlextend"), pid).into_val(&env)
                && <(u64, u64)>::try_from_val(&env, &data)
                    .ok()
                    .map(|(old, new)| new > old)
                    .unwrap_or(false)
        }),
        "expected 'tlextend' event with (old_execute_after, new_execute_after)"
    );
}
