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

//! Boundary tests for the configured proposal voting duration limits.

#![cfg(test)]

use crate::test_helpers::setup_env;
use crate::types::ContractError;
use soroban_sdk::{testutils::Address as _, Address, String};

const MIN_DURATION: u64 = 60;
const MAX_DURATION: u64 = 2_592_000;

#[test]
fn test_proposal_duration_at_minimum_is_accepted() {
    let t = setup_env();
    let proposer = Address::generate(&t.env);
    let proposal_id = t.client.create_proposal(
        &proposer,
        &String::from_str(&t.env, "Minimum duration"),
        &String::from_str(&t.env, "Minimum is inclusive"),
        &100,
        &MIN_DURATION,
    );

    let proposal = t.client.get_proposal(&proposal_id);
    assert_eq!(proposal.end_time - proposal.start_time, MIN_DURATION);
}

#[test]
fn test_proposal_duration_at_maximum_is_accepted() {
    let t = setup_env();
    let proposer = Address::generate(&t.env);
    let proposal_id = t.client.create_proposal(
        &proposer,
        &String::from_str(&t.env, "Maximum duration"),
        &String::from_str(&t.env, "Maximum is inclusive"),
        &100,
        &MAX_DURATION,
    );

    let proposal = t.client.get_proposal(&proposal_id);
    assert_eq!(proposal.end_time - proposal.start_time, MAX_DURATION);
}

#[test]
fn test_proposal_duration_below_minimum_is_rejected() {
    let t = setup_env();
    let proposer = Address::generate(&t.env);
    assert_eq!(
        t.client.try_create_proposal(
            &proposer,
            &String::from_str(&t.env, "Duration boundary"),
            &String::from_str(&t.env, "Validate configured voting duration"),
            &100,
            &(MIN_DURATION - 1),
        ),
        Err(Ok(ContractError::InvalidDurationRange))
    );
}

#[test]
fn test_proposal_duration_above_maximum_is_rejected() {
    let t = setup_env();
    let proposer = Address::generate(&t.env);
    assert_eq!(
        t.client.try_create_proposal(
            &proposer,
            &String::from_str(&t.env, "Duration boundary"),
            &String::from_str(&t.env, "Validate configured voting duration"),
            &100,
            &(MAX_DURATION + 1),
        ),
        Err(Ok(ContractError::InvalidDurationRange))
    );
}

#[test]
fn test_zero_proposal_duration_returns_invalid_duration() {
    let t = setup_env();
    let proposer = Address::generate(&t.env);
    assert_eq!(
        t.client.try_create_proposal(
            &proposer,
            &String::from_str(&t.env, "Duration boundary"),
            &String::from_str(&t.env, "Validate configured voting duration"),
            &100,
            &0,
        ),
        Err(Ok(ContractError::InvalidDuration))
    );
}
