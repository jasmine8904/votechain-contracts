# Proposal Lifecycle

## State Diagram

The diagram below mirrors the `ProposalState` enum in `contracts/governance/src/types.rs`
(`Active`, `Passed`, `Rejected`, `Executed`, `Cancelled`) and the guards enforced in
`contracts/governance/src/lib.rs`.

```mermaid
stateDiagram-v2
    [*] --> Active : create_proposal()\n[any address; duration > 0]

    Active --> Active : cast_vote()\n[ledger_timestamp <= end_time\nAND voter has not voted\nAND token balance > 0]
    Active --> Active : update_quorum()\n[admin only]
    Active --> Passed : finalise()\n[ledger_timestamp > end_time\nAND total_votes >= quorum\nAND votes_yes > votes_no]
    Active --> Rejected : finalise()\n[ledger_timestamp > end_time\nAND (total_votes < quorum\nOR votes_yes <= votes_no)]
    Active --> Cancelled : cancel()\n[admin only]

    Passed --> Executed : execute()\n[admin only\nAND ledger_timestamp >= execute_after]
    Passed --> Cancelled : cancel()\n[admin only]

    Passed --> [*]
    Rejected --> [*]
    Executed --> [*]
    Cancelled --> [*]

    note right of Active
        Illegal transitions from Active:
        - cast_vote() after end_time -> VotingPeriodEnded
        - cast_vote() by same address twice -> AlreadyVoted
        - cast_vote() with zero balance -> NoVotingPower
        - finalise() before end_time -> VotingStillOpen
        - execute() -> ProposalNotPassed
        - any call on unknown id -> ProposalNotFound
    end note

    note right of Passed
        Illegal transitions from Passed:
        - finalise() -> ProposalNotFinalisable (already finalised)
        - cast_vote() -> VotingPeriodEnded
        - update_quorum() -> ProposalNotActive
        - execute() before execute_after -> TimelockNotElapsed
        - execute() by non-admin -> Unauthorized
    end note

    note right of Rejected
        Illegal transitions from Rejected:
        - execute() -> ProposalNotPassed
        - cancel() -> ProposalNotActive
        - cast_vote() -> VotingPeriodEnded
        - finalise() -> ProposalNotFinalisable
    end note

    note right of Executed
        Illegal transitions from Executed:
        - execute() -> ProposalNotPassed
        - cancel() -> ProposalNotActive
        - finalise() -> ProposalNotFinalisable
        - cast_vote() -> VotingPeriodEnded
    end note

    note right of Cancelled
        Illegal transitions from Cancelled:
        - execute() -> ProposalNotPassed
        - cancel() -> ProposalNotActive
        - finalise() -> ProposalNotFinalisable
        - cast_vote() -> VotingPeriodEnded
    end note
```

### Illegal transition error reference

| From | Call | Guard that fails | Error |
|------|------|------------------|-------|
| any | any | proposal id does not exist | `ProposalNotFound` |
| Active | `cast_vote()` | `ledger_timestamp > end_time` | `VotingPeriodEnded` |
| Active | `cast_vote()` | address already voted | `AlreadyVoted` |
| Active | `cast_vote()` | voter token balance is zero | `NoVotingPower` |
| Active | `finalise()` | `ledger_timestamp <= end_time` | `VotingStillOpen` |
| Active | `execute()` | status is not `Passed` | `ProposalNotPassed` |
| Active | `cancel()` | caller is not admin | `Unauthorized` |
| Passed | `finalise()` | already finalised | `ProposalNotFinalisable` |
| Passed | `cast_vote()` | voting window closed | `VotingPeriodEnded` |
| Passed | `update_quorum()` | status is not `Active` | `ProposalNotActive` |
| Passed | `execute()` | caller is not admin | `Unauthorized` |
| Passed | `execute()` | `ledger_timestamp < execute_after` | `TimelockNotElapsed` |
| Passed | `cancel()` | caller is not admin | `Unauthorized` |
| Rejected | `execute()` | status is not `Passed` | `ProposalNotPassed` |
| Rejected | `cancel()` | status is not `Active` | `ProposalNotActive` |
| Rejected | `finalise()` | already finalised | `ProposalNotFinalisable` |
| Rejected | `cast_vote()` | voting window closed | `VotingPeriodEnded` |
| Executed | `execute()` | status is not `Passed` | `ProposalNotPassed` |
| Executed | `cancel()` | status is not `Active` | `ProposalNotActive` |
| Executed | `finalise()` | already finalised | `ProposalNotFinalisable` |
| Executed | `cast_vote()` | voting window closed | `VotingPeriodEnded` |
| Cancelled | `execute()` | status is not `Passed` | `ProposalNotPassed` |
| Cancelled | `cancel()` | status is not `Active` | `ProposalNotActive` |
| Cancelled | `finalise()` | already finalised | `ProposalNotFinalisable` |
| Cancelled | `cast_vote()` | voting window closed | `VotingPeriodEnded` |

---

## States

| State | Description |
|-------|-------------|
| **Active** | The proposal is open for voting. Votes can be cast and the quorum can be adjusted by the admin. This is the only mutable state. |
| **Passed** | The voting period ended, quorum was met, and `votes_yes > votes_no`. The proposal is awaiting execution once `execute_after` has elapsed. |
| **Rejected** | The voting period ended but either quorum was not met or `votes_yes <= votes_no`. Terminal state. |
| **Executed** | The admin has marked the passed proposal as executed after the timelock elapsed. Terminal state. |
| **Cancelled** | The admin cancelled the proposal while it was Active or Passed. Terminal state. |

---

## Transitions

### `create_proposal()` → Active
Any address can create a proposal by supplying a title, description, quorum threshold, and duration. The proposal's `end_time` is set to `ledger_timestamp + duration` at creation time.

### `cast_vote()` — Active stays Active
Any token holder can vote Yes, No, or Abstain while the proposal is Active and the voting window is open. Vote weight equals the voter's current token balance. The tally is updated in place; the status does not change.

### `update_quorum()` — Active stays Active
The admin can raise or lower the quorum threshold on an Active proposal at any time before finalisation.

### `finalise()` → Passed or Rejected
Anyone can call `finalise()` once `ledger_timestamp > end_time`. The outcome is determined atomically:

```
total_votes = votes_yes + votes_no + votes_abstain

if total_votes >= quorum AND votes_yes > votes_no → Passed
else                                               → Rejected
```

### `execute()` → Executed
Only the admin can call `execute()` on a Passed proposal, and only once `ledger_timestamp >= execute_after` (the timelock guard). Calling it earlier reverts with `TimelockNotElapsed`. This is a bookkeeping step; any real on-chain side-effects must be handled by the calling application.

### `cancel()` → Cancelled
Only the admin can cancel an Active or Passed proposal. Cancellation is immediate and permanent regardless of how many votes have been cast. Calling `cancel()` on a Rejected, Executed, or already-Cancelled proposal reverts with `ProposalNotActive`.

---

## Edge Cases

**Tie vote (`votes_yes == votes_no`)**
The condition requires `votes_yes > votes_no` (strict majority). A tie resolves as Rejected, even if quorum is met.

**Abstain votes count toward quorum but not outcome**
Abstain votes are included in `total_votes` for quorum calculation but do not influence the yes/no comparison. A proposal can reach quorum entirely through Abstain votes and still be Rejected.

**Zero token balance**
`cast_vote()` reverts with `NoVotingPower` if the voter's token balance is zero at the time of the call. The balance is snapshotted at vote time and stored; see ADR-003.

**Double voting**
Each address may vote exactly once per proposal. A second call reverts with `AlreadyVoted`.

**Finalise before end_time**
`finalise()` reverts with `VotingStillOpen` if called before `end_time`. There is no early-close mechanism.

**Voting after end_time**
`cast_vote()` reverts with `VotingPeriodEnded` if called after `end_time`, even if `finalise()` has not been called yet.

**Executing a Rejected or Cancelled proposal**
`execute()` requires `ProposalState::Passed`. Calling it on any other status reverts with `ProposalNotPassed`.

**Executing before the timelock elapses**
`execute()` reverts with `TimelockNotElapsed` if `ledger_timestamp < execute_after`.

**Cancelling a terminal proposal**
`cancel()` requires `ProposalState::Active` or `ProposalState::Passed`. Attempting to cancel a Rejected, Executed, or already-Cancelled proposal reverts with `ProposalNotActive`.

**Unknown proposal id**
Any call referencing a proposal id that does not exist reverts with `ProposalNotFound`.
