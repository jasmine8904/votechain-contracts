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

//! Proposal tag support — scaffold for issue #102.
//!
//! This module will store up to [`MAX_TAGS`] short string tags per proposal in
//! persistent storage and expose an index that maps a tag to the list of
//! proposal IDs it appears on.
//!
//! # Status
//! This is a **scaffold only**. All functions contain `TODO` stubs and must be
//! fully implemented before the feature is enabled in production.

#![allow(dead_code)]

// NOTE: `ContractError` is imported from the sibling `types` module.
// Full import path when integrating: `use crate::types::ContractError;`
use soroban_sdk::{contracttype, Env, String, Vec};

/// Maximum number of tags allowed per proposal.
pub const MAX_TAGS: u32 = 5;

/// Maximum byte length of a single tag string.
pub const MAX_TAG_LEN: u32 = 32;

// ---------------------------------------------------------------------------
// Tag taxonomy (must match docs/tags-taxonomy.md)
// ---------------------------------------------------------------------------

/// Canonical, lowercase taxonomy of allowed proposal tags.
///
/// This list is the single source of truth in code and MUST stay in sync with
/// `docs/tags-taxonomy.md`.  Any tag emitted by the contract or accepted by
/// [`validate_tags`] must appear here; a check fails on a tag not in this list.
pub const TAXONOMY_TAGS: [&str; 8] = [
    "treasury",
    "governance",
    "protocol",
    "security",
    "grants",
    "community",
    "upgrade",
    "meta",
];

/// Returns `true` if `tag` (already lowercased) is part of [`TAXONOMY_TAGS`].
///
/// Comparison is exact and case-sensitive; callers must normalise to lowercase
/// first (see [`normalize_tag`]).
pub fn is_taxonomy_tag(tag: &str) -> bool {
    let mut i = 0;
    while i < TAXONOMY_TAGS.len() {
        if TAXONOMY_TAGS[i] == tag {
            return true;
        }
        i += 1;
    }
    false
}

/// Normalises a tag to lowercase ASCII.
///
/// Returns `None` if the tag contains any byte outside `[a-zA-Z0-9-]`.
pub fn normalize_tag(tag: &str) -> Option<String> {
    let bytes = tag.as_bytes();
    if bytes.is_empty() || bytes.len() > MAX_TAG_LEN as usize {
        return None;
    }
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        let lower = match b {
            b'A'..=b'Z' => b + 32,
            b'a'..=b'z' | b'0'..=b'9' | b'-' => b,
            _ => return None,
        };
        out.push(lower as char);
    }
    Some(out)
}

// ---------------------------------------------------------------------------
// Storage key for tags
// ---------------------------------------------------------------------------

/// Persistent storage key for the tag list associated with a proposal.
///
/// `ProposalTags(proposal_id)` stores a `Vec<String>` of normalised tag
/// strings for the given proposal.  It is written once on proposal creation
/// and never mutated afterward.
///
/// `TagIndex(tag)` stores a `Vec<u64>` of proposal IDs that carry this tag,
/// supporting O(1) lookup of all proposals with a given tag.
#[contracttype]
pub enum TagDataKey {
    /// Tag list keyed by proposal ID (persistent storage).
    /// Key space: one entry per unique `u64` proposal ID.
    ProposalTags(u64),

    /// Reverse index: list of proposal IDs that carry this tag (persistent storage).
    /// Key space: one entry per unique normalised tag string.
    TagIndex(String),
}

// ---------------------------------------------------------------------------
// Public API (stubs)
// ---------------------------------------------------------------------------

/// Validates a slice of tag strings against the tagging rules.
///
/// Rules enforced:
/// - At most [`MAX_TAGS`] tags per proposal.
/// - Each tag must be between 1 and [`MAX_TAG_LEN`] bytes (inclusive).
/// - Tags must contain only ASCII alphanumeric characters and hyphens (`-`).
/// - After lowercasing, each tag must appear in [`TAXONOMY_TAGS`]
///   (see `docs/tags-taxonomy.md`).
///
/// # Errors
/// Returns `ContractError` (variant to be decided during full implementation)
/// if any rule is violated.
///
/// # TODO
/// Replace the stub body with real validation logic.
pub fn validate_tags(
    tags: &Vec<String>,
) -> Result<(), u32 /* TODO: replace with ContractError */> {
    if tags.len() > MAX_TAGS {
        return Err(1); // TODO: map to ContractError::TooManyTags
    }
    for i in 0..tags.len() {
        let raw = tags.get(i).unwrap();
        let s = raw.to_string();
        let normalized = match normalize_tag(&s) {
            Some(n) => n,
            None => return Err(2), // TODO: map to ContractError::InvalidTag
        };
        if !is_taxonomy_tag(&normalized) {
            return Err(3); // TODO: map to ContractError::UnknownTag
        }
    }
    Ok(())
}

/// Persists the tag list for a proposal and updates the reverse tag index.
///
/// Tags are normalised to lowercase before storage.  Duplicate tags within
/// the same `tags` slice are deduplicated on write.
///
/// This function should be called **once**, immediately after the proposal
/// itself has been written to storage.
///
/// # TODO
/// Replace the stub body with real storage write logic using [`TagDataKey`].
pub fn store_proposal_tags(_env: &Env, _proposal_id: u64, _tags: &Vec<String>) {
    // TODO: normalise tags to lowercase (see `normalize_tag`)
    // TODO: deduplicate tags
    // TODO: reject any tag not in `TAXONOMY_TAGS` (see `is_taxonomy_tag`)
    // TODO: write Vec<String> under TagDataKey::ProposalTags(proposal_id)
    // TODO: for each tag, append proposal_id to TagDataKey::TagIndex(tag)
    todo!("store_proposal_tags: not yet implemented")
}

/// Retrieves the tag list for a given proposal from persistent storage.
///
/// Returns an empty `Vec<String>` if no tags were stored for this proposal
/// (e.g., the proposal predates the tagging feature).
///
/// # TODO
/// Replace the stub body with real storage read logic.
pub fn get_proposal_tags(_env: &Env, _proposal_id: u64) -> Vec<String> {
    // TODO: read TagDataKey::ProposalTags(proposal_id) from persistent storage
    // TODO: return empty Vec if key is absent (backward-compatible default)
    todo!("get_proposal_tags: not yet implemented")
}

/// Returns the list of proposal IDs that carry a specific tag.
///
/// Uses the reverse index (`TagDataKey::TagIndex`) for O(1) lookup.
/// Returns an empty `Vec<u64>` if no proposals carry the given tag.
///
/// # TODO
/// Replace the stub body with real storage read logic.
pub fn proposals_by_tag(_env: &Env, _tag: &String) -> Vec<u64> {
    // TODO: normalise tag to lowercase before lookup (see `normalize_tag`)
    // TODO: return empty Vec if the normalised tag is not in `TAXONOMY_TAGS`
    // TODO: read TagDataKey::TagIndex(tag) from persistent storage
    // TODO: return empty Vec if key is absent
    todo!("proposals_by_tag: not yet implemented")
}
