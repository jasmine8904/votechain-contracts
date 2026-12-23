# Threat Model

**Project:** VoteChain Contracts  
**Version:** 0.2.0  
**Date:** 2026-04-25  
**Last Reviewed:** 2026-04-25  
**Next Review Due:** 2026-07-25  

---

## 1. System Overview

VoteChain is a pair of Soroban smart contracts deployed on the Stellar blockchain:

- **Governance contract** — proposal creation, voting, finalisation, execution, cancellation
- **Token contract** — SEP-41-compatible governance token (balances, transfers, mint, burn)

All contract state is stored on-chain. Two off-chain components are now in scope as attack surfaces:

- **Widget** — embeddable frontend widget that lets third-party sites display proposals and submit votes on behalf of a user
- **SDK** — npm client library used by integrators to build transactions, read contract state, and submit votes

---

## 1.1 Review Cadence

This threat model is a living document and must be reviewed **quarterly** (every three months).

- **Cadence:** Quarterly, tracked by a recurring task in the project issue tracker.
- **Owner:** Security maintainer (or the maintainer on rotation if unassigned).
- **Last Reviewed:** 2026-04-25
- **Next Review Due:** 2026-07-25
- **Trigger:** The recurring quarterly task opens a review issue; the review must be completed before the next review date.

Each review must:

1. Re-validate the trust boundaries, assets, and threat actors against the current codebase.
2. Add or update threat-analysis entries for any new attack surface (e.g. widget, SDK, new contract entry points).
3. Update the **Last Reviewed** and **Next Review Due** fields in the header of this document.
4. Record the outcome in `CHANGELOG.md` under an `Unreleased` or dated section, referencing this document and summarising what changed (new surfaces, changed residual risks, accepted risks).

A review with no material changes still requires a CHANGELOG entry stating that the threat model was reviewed and no changes were required.

---

## 2. Trust Boundaries

| Actor | Trust Level | Capabilities |
|-------|-------------|--------------|
| Admin | Privileged | Execute/cancel proposals, update quorum, mint/burn tokens |
| Token holder | Unprivileged | Create proposals, cast votes |
| Anyone | Untrusted | Call `finalise`, `get_proposal`, `has_voted`, `proposal_count` |
| Soroban runtime | Trusted | Enforces auth, atomicity, storage isolation |
| Token contract | Trusted (deployed by admin) | Returns balances used as vote weight |
| Widget host page | Untrusted | Controls the embedding page, can observe or tamper with widget DOM and network calls |
| Widget user (browser) | Untrusted | Signs transactions via wallet; may be phished by a malicious host page |
| SDK integrator | Semi-trusted | Builds and submits transactions; may misconfigure network, contract IDs, or signing |
| npm registry / package supply chain | Untrusted | Distributes the SDK package; compromise could ship malicious code |

---

## 3. Assets

| Asset | Sensitivity | Location |
|-------|-------------|----------|
| Admin address | High | Instance storage (`DataKey::Admin`) |
| Voting token address | High | Instance storage (`DataKey::VotingToken`) |
| Proposal state (status, tallies) | High | Persistent storage (`DataKey::Proposal(id)`) |
| Vote records | Medium | Persistent storage (`DataKey::HasVoted(id, addr)`) |
| Token balances | High | Token contract persistent storage |

---

## 4. Threat Actors

**T1 — Malicious voter**
Goal: cast more votes than their token balance entitles them to, or vote multiple times.

**T2 — Malicious proposer**
Goal: create proposals that pass without genuine community support (e.g., with a quorum of 1).

**T3 — Malicious admin**
Goal: abuse privileged functions to cancel legitimate proposals, execute rejected ones, or replace the voting token.

**T4 — External attacker (no tokens)**
Goal: manipulate proposal outcomes, drain balances, or disrupt governance without holding tokens.

**T5 — Compromised token contract**
Goal: return inflated balances to favoured voters, enabling vote weight manipulation.

**T6 — Malicious widget host**
Goal: trick a user into signing a vote or transaction they did not intend, or misrepresent proposal state shown in the widget.

**T7 — Malicious or compromised SDK package**
Goal: exfiltrate signing material, redirect transactions to a malicious contract, or submit votes on behalf of integrators.

---

## 5. Threat Analysis

### T1 — Malicious voter

| Threat | Mitigation | Residual risk |
|--------|-----------|---------------|
| Vote multiple times on one proposal | `has_voted` guard + `mark_voted` before `save_proposal` | None |
| Vote with zero balance | `weight <= 0` check returns `NoVotingPower` | None |
| Inflate weight via token recycling | Transfer tokens to another address after voting; second address votes with same tokens | **Medium** — see Known Issues KI-001 |
| Overflow vote tally | `checked_add` returns `VoteTallyOverflow` error | None |

### T2 — Malicious proposer

| Threat | Mitigation | Residual risk |
|--------|-----------|---------------|
| Set quorum = 1 to pass with minimal votes | Quorum is caller-supplied; admin can update via `update_quorum` | Low — admin oversight required |
| Create spam proposals | No proposal creation fee or rate limit | Low — no economic damage, only storage cost |

### T3 — Malicious admin

| Threat | Mitigation | Residual risk |
|--------|-----------|---------------|
| Cancel a legitimate proposal | `cancel` is admin-only by design | Accepted — admin is a trusted role |
| Execute a rejected proposal | `execute` requires `ProposalStatus::Passed` | None |
| Replace voting token post-init | `initialize` is guarded by `is_initialized`; no `set_voting_token` function exists | None |
| Replace admin | No `set_admin` function exists after init | None |

### T4 — External attacker

| Threat | Mitigation | Residual risk |
|--------|-----------|---------------|
| Forge a vote for another address | `voter.require_auth()` enforced by Soroban | None |
| Re-initialise contract | `AlreadyInitialized` guard fires before auth check | None |
| Call `finalise` early | `VotingStillOpen` check on `end_time` | None |
| Call `execute` on non-passed proposal | `ProposalNotPassed` check | None |

### T5 — Compromised token contract

| Threat | Mitigation | Residual risk |
|--------|-----------|---------------|
| Return inflated balance for a voter | No mitigation — governance contract trusts the configured token | **High** — admin must deploy a trustworthy token |

### T6 — Malicious widget host

| Threat | Mitigation | Residual risk |
|--------|-----------|---------------|
| Host page alters displayed proposal state (e.g. hides quorum or tallies) | Widget reads state directly from the contract via RPC; integrators should pin the widget version and verify contract IDs | **Medium** — users must trust the host page they are viewing |
| Host page injects scripts to intercept wallet prompts | Widget requests signatures only through the user's wallet; no private keys or seeds are handled by the widget | **Medium** — wallet UI is the final confirmation boundary |
| Clickjacking / UI redress over the widget | Widget should be embedded via iframe with appropriate framing restrictions; host pages are untrusted | **Low** — depends on integrator configuration |
| Widget submits a vote for a different proposal than displayed | Transaction arguments are built from the proposal ID rendered in the widget; wallet shows the actual contract call | **Low** — user must review wallet confirmation |

### T7 — Malicious or compromised SDK package

| Threat | Mitigation | Residual risk |
|--------|-----------|---------------|
| Malicious SDK version exfiltrates secret keys | SDK never accepts or stores secret keys; signing is delegated to the caller's wallet or signer | **Medium** — integrators must not pass secrets into the SDK |
| SDK redirects transactions to an attacker-controlled contract | Contract IDs are caller-supplied and visible in the built transaction; integrators should pin known contract IDs | **Medium** — integrator configuration is trusted |
| Supply-chain compromise of the npm package | Publish with provenance, lockfile pinning, and dependency review; consumers should pin exact versions | **Medium** — npm ecosystem risk is outside contract control |
| SDK misconfigures network passphrase or RPC endpoint | Documented defaults and explicit network configuration; transactions fail signature/network validation if mismatched | **Low** — misconfiguration causes failed transactions, not silent fund loss |

---

## 6. Out-of-Scope Threats

- Stellar network-level attacks (eclipse, validator collusion)
- Soroban runtime bugs
- Key compromise of the admin account (operational security)
- Social engineering of token holders
- Compromise of the user's browser, wallet extension, or operating system
- Vulnerabilities in third-party wallet software used to sign widget/SDK transactions

---

## 7. Security Properties

1. **Vote integrity** — each address votes at most once per proposal with weight equal to its live token balance.
2. **Admin confinement** — admin can only cancel active proposals and execute passed ones; cannot alter vote tallies or voter records.
3. **Initialisation safety** — contract can only be initialised once; admin and token addresses are immutable after init.
4. **Arithmetic safety** — all tally arithmetic uses `checked_add`; overflow returns a contract error rather than panicking.
5. **Finalisation correctness** — pass condition (`total >= quorum && yes > no`) is evaluated atomically at finalisation time.
6. **Off-chain client safety** — the widget and SDK never handle private keys or seeds; all signing is performed by the user's wallet, and contract calls are visible in the wallet confirmation prompt.
