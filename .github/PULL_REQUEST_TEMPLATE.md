## Summary

<!-- What does this PR do and why? Link related issues with "Closes #N". -->

## Changes

<!-- Brief bullet list of what changed. -->

## Checklist

- [ ] Tests added or updated (`cargo test` passes)
- [ ] `cargo clippy` passes with no warnings
- [ ] `cargo fmt` applied
- [ ] Documentation updated (README, inline docs, or `docs/`)
- [ ] CHANGELOG updated (if user-facing change)
- [ ] No secrets or private keys committed

## Audit Scope Checklist

<!--
Required for any PR that touches contract code (contracts/, storage, auth, or
token/value handling). See docs/security/audit-scope.md for the full scope and
the SEC documents referenced below. Mark items N/A with a short reason when
they do not apply.
-->

### Contributor self-assessment

- [ ] **Auth-first**: every state-changing entry point authenticates the caller
      before reading or mutating state (see `docs/security/audit-scope.md`,
      SEC auth section)
- [ ] **Zero-address checks**: all address parameters are validated against the
      zero address where required (see `docs/security/audit-scope.md`,
      SEC input-validation section)
- [ ] **Overflow**: arithmetic uses checked/saturating operations or is proven
      bounded; no unchecked casts or unchecked math on user-controlled values
      (see `docs/security/audit-scope.md`, SEC arithmetic section)
- [ ] **Reentrancy**: external calls follow checks-effects-interactions and/or
      are guarded by a reentrancy lock; no state read after an external call
      that could be re-entered (see `docs/security/audit-scope.md`,
      SEC reentrancy section)
- [ ] **Scope mapping**: each contract change in this PR is mapped to the
      corresponding item(s) in `docs/security/audit-scope.md`
- [ ] **SEC docs**: relevant SEC documents under `docs/security/` were reviewed
      and updated if the change alters documented behavior or assumptions

### Reviewer confirmation

- [ ] Auth-first item reviewed and confirmed addressed (or N/A justified)
- [ ] Zero-address checks reviewed and confirmed addressed (or N/A justified)
- [ ] Overflow item reviewed and confirmed addressed (or N/A justified)
- [ ] Reentrancy item reviewed and confirmed addressed (or N/A justified)
- [ ] Change-to-audit-scope mapping verified against
      `docs/security/audit-scope.md`
- [ ] Referenced SEC documents confirmed current for this change