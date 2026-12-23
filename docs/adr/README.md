# Architecture Decision Records

This directory contains ADRs for VoteChain — records of significant architectural choices made during development.

The full index of every ADR, with its status and date, lives in [INDEX.md](INDEX.md).

## Status values

| Status | Meaning |
|--------|---------|
| Proposed | Drafted and under discussion; not yet binding. |
| Accepted | In force. |
| Superseded | Replaced by another ADR (the replacement is named in the record). |

## Duplicate numbers

Earlier, independently-merged PRs produced duplicate ADR numbers. They have been
resolved as follows:

- `ADR-001-contract-upgrade-strategy.md` was renumbered to
  [ADR-017](ADR-017-contract-upgrade-strategy.md); `ADR-001` is
  [Use Stellar Soroban as the smart contract platform](ADR-001-stellar-soroban-platform.md).
- `ADR-007-delegation-design.md` keeps `ADR-007`; `ADR-007-multisig-admin.md` was
  renumbered to [ADR-018](ADR-018-multisig-admin.md) and
  `ADR-007-voting-power-snapshot.md` was renumbered to
  [ADR-019](ADR-019-voting-power-snapshot.md).
- `ADR-004` and `ADR-013` duplicates were resolved the same way: the later file
  was renumbered to the next free number and the canonical record kept its number.

See [INDEX.md](INDEX.md) for the authoritative list.

## Creating a new ADR

Copy [TEMPLATE.md](TEMPLATE.md), take the next free number from
[INDEX.md](INDEX.md), fill in the status and date, and open a PR. Update
[INDEX.md](INDEX.md) in the same PR.
