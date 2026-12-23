# Storage Data Dictionary

This document catalogs all on-chain storage keys and core data structures used by the VoteChain contracts.

## Governance Contract (`contracts/governance`)

### Storage Key Enum: `DataKey`

Every variant of `DataKey` in `contracts/governance/src/storage.rs` is listed below. "TTL" describes the expiry behaviour of the entry: **Instance** entries live for the lifetime of the contract instance and are never bumped individually; **Persistent** entries expire unless extended; **Temporary** entries expire at the end of their TTL and are never bumped by this contract. Where a persistent key is bumped, the constants are `TTL_MIN_LEDGERS = 2_592_000` (30 days, bump threshold) and `TTL_MAX_LEDGERS = 3_110_400` (36 days, extend-to target) — see [TTL Bump Strategy](#ttl-bump-strategy-issue-43).

| Key | Payload Type | Storage Tier | TTL Behavior | Read By | Written By | Purpose |
|---|---|---|---|---|---|---|
| `Proposal(u64)` | `Proposal` | Persistent | Bumped on every read and write via `extend_ttl(key, TTL_MIN_LEDGERS, TTL_MAX_LEDGERS)` (threshold 2,592,000 ledgers, extend to 3,110,400 ledgers). | `load_proposal` (called by `get_proposal`, `cast_vote`, `finalise`, `execute`, `cancel`) | `save_proposal` (called by `create_proposal`, `cast_vote`, `finalise`, `execute`, `cancel`) | Stores proposal record by proposal ID. |
| `ProposalCount` | `u64` | Instance | Instance lifetime; no per-key bump. | `create_proposal` (to allocate the next ID), `get_proposal_count` | `create_proposal` (incremented after a successful create) | Monotonic counter for next proposal ID. |
| `HasVoted(u64, Address)` | `bool` | Persistent | Not bumped by this contract; relies on the proposal's own TTL window. | `cast_vote` (duplicate-vote check) | `cast_vote` (set to `true` after a vote is recorded) | Fast flag for duplicate-vote checks per proposal + voter. |
| `VoteRecord(u64, Address)` | `VoteRecord` | Persistent | Not bumped by this contract; relies on the proposal's own TTL window. | `get_vote_record` (audit/query helper) | `cast_vote` | Stores full vote choice + vote weight for auditability. |
| `VoterSnapshot(u64, Address)` | `i128` | Persistent | Not bumped by this contract; relies on the proposal's own TTL window. | `cast_vote` (weight lookup), `get_voter_snapshot` | `cast_vote` (snapshot taken on first vote) | Stores token-balance snapshot at vote time per voter/proposal. |
| `LastProposal(Address)` | `u64` | Persistent | Not bumped by this contract; cooldown is short-lived relative to the default persistent TTL. | `create_proposal` (cooldown check) | `create_proposal` (records the creation timestamp) | Stores last proposal timestamp per proposer for cooldown checks. |
| `Admin` | `Address` | Instance | Instance lifetime; no per-key bump. | `require_admin`, `get_admin`, `initialize` (guard against re-init) | `initialize`, `set_admin` | Governance admin account. |
| `VotingToken` | `Address` | Instance | Instance lifetime; no per-key bump. | `create_proposal`, `cast_vote`, `get_voting_token` | `initialize`, `set_voting_token` | Token contract used for vote weight and proposal threshold checks. |
| `MinProposalBalance` | `i128` | Instance | Instance lifetime; no per-key bump. | `create_proposal`, `get_min_proposal_balance` | `initialize`, `set_min_proposal_balance` | Minimum token balance required to create a proposal. |
| `ProposalCooldown` | `u64` | Instance | Instance lifetime; no per-key bump. | `create_proposal`, `get_proposal_cooldown` | `initialize`, `set_proposal_cooldown` | Cooldown in seconds between proposals per proposer. |
| `Version` | `(u32, u32, u32)` | Instance | Instance lifetime; no per-key bump. | `version` | `initialize` | Contract semantic version tuple `(major, minor, patch)`. |
| `ContractState` | `ContractState` | Instance | Instance lifetime; no per-key bump. | `initialize` (re-init guard), `get_contract_state`, all mutating entry points via state guard | `initialize` (sets `Ready`) | Governance contract lifecycle state. |
| `Delegation(Address)` | `Address` | Persistent | Not bumped by this contract; delegates must re-delegate if the entry expires. | `get_delegate`, `cast_vote` (delegated weight resolution) | `delegate`, `revoke_delegation` (removes the entry) | Maps a delegator address to the address currently voting on its behalf. |
| `MultisigAdmins` | `Vec<Address>` | Instance | Instance lifetime; no per-key bump. | `require_multisig_admin`, `get_multisig_admins` | `initialize`, `set_multisig_admins` | Ordered set of addresses authorised to co-sign admin actions. |
| `MultisigThreshold` | `u32` | Instance | Instance lifetime; no per-key bump. | `require_multisig_admin`, `get_multisig_threshold` | `initialize`, `set_multisig_threshold` | Number of admin signatures required to approve a pending action. |
| `PendingAction(u64)` | `PendingAction` | Persistent | Not bumped by this contract; pending actions expire with the default persistent TTL and must be re-proposed if evicted. | `get_pending_action`, `approve_action`, `execute_action`, `cancel_action` | `propose_action`, `approve_action` (appends approver), `execute_action` / `cancel_action` (removes the entry) | Stores a multi-sig admin action awaiting approvals. |
| `PendingActionCount` | `u64` | Instance | Instance lifetime; no per-key bump. | `propose_action` (to allocate the next ID), `get_pending_action_count` | `propose_action` (incremented after a successful proposal) | Monotonic counter for pending multi-sig action IDs. |

> **Migration note:** `Proposal`, `HasVoted`, `VoteRecord`, `VoterSnapshot`, `LastProposal`, `Delegation` and `PendingAction` are persistent and therefore subject to state expiration. Only `Proposal(u64)` is actively bumped; any migration or upgrade script that reads the other persistent keys must account for entries that may already have been evicted.

### Structs

#### `Proposal`

| Field | Type | Description / Constraints |
|---|---|---|
| `id` | `u64` | Unique proposal identifier. |
| `proposer` | `Address` | Address that created the proposal. |
| `title` | `String` | Human-readable proposal title. Length validated in contract. |
| `description` | `String` | Proposal details. Length validated in contract. |
| `votes_yes` | `i128` | Running weighted tally for `Yes` votes. |
| `votes_no` | `i128` | Running weighted tally for `No` votes. |
| `votes_abstain` | `i128` | Running weighted tally for `Abstain` votes. |
| `quorum` | `i128` | Minimum total vote weight required to finalise with quorum. |
| `start_time` | `u64` | Voting start timestamp (ledger time). |
| `end_time` | `u64` | Voting end timestamp (ledger time). |
| `state` | `ProposalState` | Current proposal lifecycle state. |

#### `VoteRecord`

| Field | Type | Description / Constraints |
|---|---|---|
| `vote_type` | `Vote` | Voter's selected option (`Yes`, `No`, `Abstain`). |
| `weight` | `i128` | Snapshotted vote weight used for this vote. |

### Enums

#### `ContractState`
- `Uninitialized`: contract deployed but not initialized.
- `Ready`: contract initialized and operational.

#### `ProposalState`
- `Active`: proposal is currently open for voting.
- `Passed`: voting ended and proposal met pass conditions.
- `Rejected`: voting ended and proposal failed.
- `Executed`: passed proposal has been executed.
- `Cancelled`: proposal was cancelled.

#### `Vote`
- `Yes`: affirmative vote.
- `No`: negative vote.
- `Abstain`: abstention.

#### `ContractError` (Governance)
- `AdminNotSet`
- `NotAdmin`
- `VotingTokenNotSet`
- `InvalidQuorum`
- `InvalidDuration`
- `ProposalNotFound`
- `ProposalNotActive`
- `VotingPeriodEnded`
- `VotingStillOpen`
- `AlreadyVoted`
- `NoVotingPower`
- `ProposalNotPassed`
- `AlreadyInitialized`
- `VoteTallyOverflow`
- `InsufficientBalance`
- `ProposalCooldown`
- `TitleTooLong`
- `DescriptionTooLong`
- `InvalidTitle`
- `InvalidDescription`
- `InvalidDurationRange`
- `QuorumExceedsSupply`

## Token Contract (`contracts/token`)

### Storage Key Enum: `TokenDataKey`

Every variant of `TokenDataKey` in `contracts/token/src/storage.rs` is listed below. The token contract does not currently bump any persistent key; persistent entries rely on the default persistent TTL and temporary entries expire at the end of their own TTL.

| Key | Payload Type | Storage Tier | TTL Behavior | Read By | Written By | Purpose |
|---|---|---|---|---|---|---|
| `Balance(Address)` | `i128` | Persistent | Not bumped; expires with the default persistent TTL unless the entry is rewritten. | `balance`, `transfer`, `transfer_from`, `mint`, `burn`, `stake`, `unstake` | `initialize` (optional initial mint), `transfer`, `transfer_from`, `mint`, `burn`, `stake`, `unstake` | Token balance per holder address. |
| `Allowance(Address, Address)` | `i128` | Temporary | Temporary entry; expires at the end of its TTL and is never bumped. Spenders must be re-approved after expiry. | `allowance`, `transfer_from`, `burn_from` | `approve` (sets/overwrites), `transfer_from` / `burn_from` (decrements) | Spending allowance from owner to spender. |
| `TotalSupply` | `i128` | Instance | Instance lifetime; no per-key bump. | `total_supply`, `mint`, `burn` | `initialize`, `mint` (increments), `burn` (decrements) | Aggregate circulating token supply. |
| `Admin` | `Address` | Instance | Instance lifetime; no per-key bump. | `require_admin`, `get_admin`, `initialize` (guard against re-init) | `initialize`, `set_admin` | Token admin address (mint/burn/admin operations). |
| `Version` | `(u32, u32, u32)` | Instance | Instance lifetime; no per-key bump. | `version` | `initialize` | Contract semantic version tuple `(major, minor, patch)`. |
| `StakeRecord(Address)` | `StakeRecord` | Persistent | Not bumped; expires with the default persistent TTL unless the holder re-stakes or unstakes. | `get_stake`, `stake`, `unstake`, `claim_rewards` | `stake` (creates/updates), `unstake` (updates or removes), `claim_rewards` (resets accrued rewards) | Per-holder staking position (amount and accrued rewards). |

> **Migration note:** `Allowance` entries are temporary and may vanish between upgrades; migrations must not assume an allowance still exists. `Balance` and `StakeRecord` are persistent and may be evicted if untouched for the default persistent TTL.

### Enums

#### `ContractError` (Token)
- `AdminNotSet`
- `NotAdmin`
- `InvalidAmount`
- `InsufficientBalance`
- `AllowanceExceeded`
- `InvalidNewAdmin`

## Notes on Storage Isolation

- Governance and token contracts each namespace storage with contract-specific key enums (`DataKey`, `TokenDataKey`).
- Soroban serializes enum discriminants as part of the key, so variants cannot collide even when payload shapes match.
- Instance keys are singleton config/state values.
- Persistent keys hold long-lived per-entity state.
- Temporary keys are used for short-lived allowances.

### Cross-check Against `storage.rs`

The tables above are maintained by hand and must be re-verified whenever either storage module changes:

- `contracts/governance/src/storage.rs` — `DataKey` variants: `Proposal`, `ProposalCount`, `HasVoted`, `VoteRecord`, `VoterSnapshot`, `LastProposal`, `Admin`, `VotingToken`, `MinProposalBalance`, `ProposalCooldown`, `Version`, `ContractState`, `Delegation`, `MultisigAdmins`, `MultisigThreshold`, `PendingAction`, `PendingActionCount`.
- `contracts/token/src/storage.rs` — `TokenDataKey` variants: `Balance`, `Allowance`, `TotalSupply`, `Admin`, `Version`, `StakeRecord`.

When adding a variant, add a row to the matching table with its tier, TTL behavior, and the functions that read and write it. When removing or renaming a variant, update the row in the same change.

## TTL Bump Strategy (Issue #43)

Soroban persistent storage entries expire after their TTL (time-to-live) elapses without being bumped. Long-lived proposals (up to 30-day voting windows) risk having their storage entries silently evicted mid-vote unless the TTL is actively maintained.

### Constants

| Constant | Value (ledgers ≈ seconds) | Meaning |
|---|---|---|
| `TTL_MIN_LEDGERS` | 2,592,000 | 30 days — bump threshold: skip the bump when the remaining TTL exceeds this value |
| `TTL_MAX_LEDGERS` | 3,110,400 | 36 days — target TTL after a bump (matches Stellar's persistent-entry bump amount) |

At approximately 1 ledger per second these constants translate directly to seconds.

### When Bumps Fire

`extend_ttl(key, TTL_MIN_LEDGERS, TTL_MAX_LEDGERS)` is called on the `Proposal(id)` storage key:

- **`save_proposal`** — after every write (proposal creation, vote tally update, state transition).
- **`load_proposal`** — on every successful read (vote validation, finalisation, execution).

This ensures that any code path touching a proposal also refreshes its TTL, without requiring a separate keeper bot.

### Cost Implications

Each `extend_ttl` call costs one additional host-function invocation. The cost is proportional to the size of the storage entry being bumped (the `Proposal` struct). In practice this adds a small constant overhead to every `create_proposal`, `cast_vote`, `finalise`, `execute`, and `cancel` call. The overhead is bounded and well within the per-invocation resource limits of Soroban.

For high-frequency access patterns (e.g., a very popular proposal with many voters) the bump is effectively free because Soroban skips the ledger-level update when the remaining TTL already exceeds `TTL_MIN_LEDGERS`.

References:
- [Soroban State Expiration](https://developers.stellar.org/docs/learn/soroban/storage/state-expiration)
- [CAP-0046: State Expiration](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0046.md)

## Off-Chain Indexer Storage

The off-chain indexer uses PostgreSQL to mirror on-chain proposal data for fast querying.

### `proposals` Table

| Column | Type | Description |
|---|---|---|
| `id` | `BIGINT` | Proposal ID (from on-chain counter) |
| `title` | `TEXT` | Proposal title |
| `description` | `TEXT` | Proposal description |
| `state` | `TEXT` | Current state (`active`, `passed`, `rejected`, `executed`, `cancelled`) |
| `proposer` | `TEXT` | Proposer address |
| `votes_yes` | `NUMERIC` | Weighted yes-vote tally |
| `votes_no` | `NUMERIC` | Weighted no-vote tally |
| `votes_abstain` | `NUMERIC` | Weighted abstain-vote tally |
| `quorum` | `NUMERIC` | Minimum total votes required |
| `start_time` | `BIGINT` | Voting start Unix timestamp |
| `end_time` | `BIGINT` | Voting end Unix timestamp |
| `execute_after` | `BIGINT` | Earliest execution Unix timestamp (0 if not passed) |
| `search_vector` | `tsvector` (generated) | Full-text search vector combining title (A) and description (B) |

### Full-Text Search Index (Issue #40)

Migration `003_add_proposal_search.sql` adds a generated `tsvector` column and a GIN index:

```sql
ALTER TABLE proposals
  ADD COLUMN search_vector tsvector
    GENERATED ALWAYS AS (
      setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
      setweight(to_tsvector('english', coalesce(description, '')), 'B')
    ) STORED;

CREATE INDEX proposals_search_idx ON proposals USING GIN (search_vector);
```

- **Weight A** (title) — title matches score higher than description matches.
- **Weight B** (description) — matched but ranked lower than title hits.
- The `'english'` dictionary applies stemming and stop-word removal (case-insensitive by default).
- Queries use `websearch_to_tsquery('english', $1)` with parameterised input to prevent SQL injection.
- Results are ordered by `ts_rank` (relevance) when a `?q=` parameter is present, and by `id DESC` otherwise.
