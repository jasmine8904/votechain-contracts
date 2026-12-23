# Test Coverage Justification

## Coverage Tracking

- CI already tracks coverage using `cargo llvm-cov` in `.github/workflows/ci.yml`.
- The coverage job now enforces an 80% line coverage threshold for each contract crate individually:
  - `votechain-governance`
  - `votechain-token`

## Per-Area Coverage Floors

In addition to the per-crate contract threshold above, `codecov.yml` defines an enforced coverage floor for each area of the repository:

| Area | Floor |
| --- | --- |
| Backend | >= 80% |
| Frontend | >= 70% |
| Indexer | >= 75% |

These floors are configured as Codecov status checks in `codecov.yml`, so CI fails whenever coverage for an area drops below its floor. The floors are intentionally differentiated by area: the backend carries the highest floor because it holds the core contract-adjacent logic and security-sensitive paths, the indexer sits slightly lower to reflect its narrower, integration-heavy surface, and the frontend has the lowest floor because a meaningful share of its code is presentational and exercised indirectly through end-to-end flows.

The backend floor (80%) is aligned with the existing 80% per-crate contract threshold, so the contract crates and the backend area are held to the same standard. The frontend and indexer floors are set below that bar to acknowledge their different risk profiles while still preventing coverage regressions. Any change that lowers an area below its floor must either add tests or be justified in this document.

## Added Coverage

The following missing token contract paths are now covered by tests:

- `TokenContract::initialize` zero-address rejection.
- `TokenContract::get_version` return value.
- `TokenContract::approve` allowance storage and operator behavior.
- `TokenContract::transfer_from` happy path with sufficient allowance.
- `TokenContract::transfer_from` failure on insufficient allowance.
- `TokenContract::transfer_from` failure on insufficient balance.
- `TokenContract::approve` zero-address rejection.

## Justified Uncovered Lines

A small number of low-risk internal branches remain intentionally untested because they are either:

- edge-case defensive paths that are only reachable from invalid client input or malformed ledger state,
- low-value variants of already-covered logic, or
- contract API behaviors that are outside the normal expected usage model.

### Example justification

- `TokenContract::transfer_from` with a negative `amount` is not exercised because the contract API should be used with non-negative transfer amounts. The contract currently validates positive transfer values on the direct `transfer` path and coercing a negative allowance-based transfer is an unsupported misuse case.

- `TokenContract::approve` with `owner == spender` is allowed by design as an idempotent approval semantics path and is low-risk. The functional behavior is equivalent to updating the allowance and is covered by the general allowance test.

If coverage analysis later identifies any of these residual lines as actual regressions, they can be covered with focused tests as part of follow-up work.
