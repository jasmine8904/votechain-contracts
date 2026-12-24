# Contributing to VoteChain

Thank you for contributing! VoteChain is an open-source governance protocol built on Stellar Soroban.

---

## Table of Contents

- [Getting Started](#getting-started)
  - [Video Walkthrough](#video-walkthrough)
- [Issue Triage Process](#issue-triage-process)
- [Branch Protection Rules](#branch-protection-rules)
- [Branching Strategy](#branching-strategy)
- [Commit Messages](#commit-messages)
- [Development Workflow](#development-workflow)
  - [Observability and logging](#observability-and-logging)
  - [Running Tests by Area](#running-tests-by-area)
- [Architecture Decision Records](#architecture-decision-records)
- [Pull Request Process](#pull-request-process)
- [Code Review Expectations](#code-review-expectations)
- [Documenting Security Findings](#documenting-security-findings)
- [Security Regression Tests](#security-regression-tests)
- [Flaky Tests: Quarantine and Retry Policy](#flaky-tests-quarantine-and-retry-policy)
- [Reporting Bugs](#reporting-bugs)
- [License](#license)

---

## Getting Started

**Prerequisites:** Rust stable toolchain, `wasm32-unknown-unknown` target, and (optionally) Docker.

```bash
git clone https://github.com/veracindarella/votechain-contracts.git
cd votechain-contracts
rustup target add wasm32-unknown-unknown
make test
```

For a fully reproducible environment without a local Rust installation, use Docker:

```bash
docker compose run --rm dev make test
```

### Video Walkthrough

New to VoteChain?  Watch the **[Video Walkthrough for First-Time Contributors](docs/video-walkthrough.md)** — a ~10-minute screen-recording that covers the complete workflow end-to-end:

- Cloning the repository
- Installing Rust, the WebAssembly target, and the Stellar CLI
- Running the full test suite with `make test`
- Making a small change and verifying nothing broke
- Committing with Conventional Commits and opening a pull request

A full written transcript is included in the doc for accessibility.

> **Video status:** 🎬 Pending recording — the placeholder and transcript are
> already in place; the video link will be updated once it is recorded and
> uploaded.

---

### Setting up pre-commit hooks

VoteChain uses [pre-commit](https://pre-commit.com/) to run secret scanning before every commit. This prevents accidental exposure of private keys, mnemonics, or API tokens.

Install the hooks once after cloning:

```bash
# Install the pre-commit tool (Python 3.8+ required)
pip install pre-commit

# Register the hooks with your local clone
pre-commit install
```

After installation, every `git commit` automatically runs `detect-secrets` and the private-key check against your staged changes. A failed check aborts the commit and prints which file triggered the alert.

You can also run the hooks manually at any time:

```bash
# Scan all tracked files
pre-commit run --all-files

# Scan only staged changes
pre-commit run
```

If a finding is a false positive (e.g., a test fixture or a generated hash), add it to `.secrets.baseline` and commit the updated baseline:

```bash
# Regenerate the baseline with the false positive acknowledged
detect-secrets scan --baseline .secrets.baseline

# Review the diff, then stage and commit
git add .secrets.baseline
git commit -m "chore: update secrets baseline"
```

> Secrets in CI are also scanned by the `secret-scan` job in `.github/workflows/ci.yml` using [gitleaks](https://github.com/gitleaks/gitleaks-action). Both the local hook and the CI job must pass for a PR to be mergeable.

---

## Issue Triage Process

To maintain clarity and prioritise work effectively, all new issues follow a standardised triage workflow.

### Who triages?

- **Maintainers** perform initial triage.
- Triage should happen at least **weekly**.
- New issues are triaged **within 3 days** of creation.

### How to triage an issue

1. **Review the issue** for completeness:
   - Bug reports should include steps to reproduce and expected vs. actual behaviour.
   - Feature requests should clearly state the motivation and acceptance criteria.
   - If incomplete, request additional information using the relevant template.

2. **Apply labels** using this taxonomy:

   | Label | When to use |
   | ----- | ----------- |
   | `bug` | Unintended behaviour |
   | `enhancement` | New feature or capability improvement |
   | `documentation` | Docs, guides, or examples |
   | `good first issue` | Simple, well-scoped task suitable for newcomers |
   | `help wanted` | Needs community contribution; maintainers may not prioritise |
   | `security` | Security-related issues (use private disclosure for vulnerabilities) |
   | `question` | Request for information or clarification |
   | `blocked` | Waiting on external dependency or decision |
   | `critical` | Severely impacts functionality or security |
   | `high` | Important; should be scheduled soon |
   | `medium` | Standard priority |
   | `low` | Nice to have; backlog |

3. **Assign a priority label** (`critical`, `high`, `medium`, or `low`) based on impact and urgency.

4. **Assign an owner** if you have capacity, or leave unassigned and add `help wanted`.

### Response SLA expectations

Response times and resolution targets by priority:

| Priority | Response SLA | Resolution Target |
| -------- | ------------ | ----------------- |
| 🔴 Critical | 24 hours | 1 week |
| 🟠 High | 72 hours | 2 weeks |
| 🟡 Medium | 1 week | 1 month |
| 🟢 Low | Best effort | Backlog |

**Definition:**

- **Response SLA:** Time for maintainer to acknowledge the issue, ask clarifying questions, or begin work.
- **Resolution target:** Estimated time to merge a PR or close the issue.

### Stale issues

- Issues with no activity for **60 days** are marked with the `stale` label and a comment explaining the inactivity.
- If no response within **30 days** of the stale warning, the issue is closed automatically.
- Reopening is always possible if the original concern is still valid.

---

The `main` branch is protected. These rules are enforced via GitHub branch protection settings and cannot be bypassed by any contributor, including maintainers.

### Enforced rules

| Rule | Setting |
| ---- | ------- |
| Require CI to pass before merge | ✅ Enabled — all status checks must be green |
| Require pull request before merging | ✅ Enabled — direct pushes to `main` are blocked |
| Required approving reviews | **1** — at least one maintainer approval is required |
| Dismiss stale reviews on new push | ✅ Enabled — approval is invalidated when new commits are pushed |
| Force pushes | ❌ Disabled — history rewriting on `main` is not allowed |
| Branch deletions | ❌ Disabled — `main` cannot be deleted |

### Required status checks

The following CI jobs must pass before a PR can be merged:

- `test` — full test suite (`make test`)
- `security-regression` — security regression suite (`cargo test security_regression_tests`)
- `fmt-check` — formatting check (`make fmt-check`)
- `lint` — Clippy warnings-as-errors (`make lint`)
- `audit` — dependency vulnerability scan (`cargo audit`)

### Configuring branch protection (maintainers only)

To apply or update these rules on GitHub:

1. Go to **Settings → Branches** in the repository.
2. Under **Branch protection rules**, click **Add rule** (or edit the existing `main` rule).
3. Set **Branch name pattern** to `main`.
4. Enable the following options:
   - ✅ **Require a pull request before merging**
     - Set **Required approvals** to `1`
     - ✅ **Dismiss stale pull request approvals when new commits are pushed**
   - ✅ **Require status checks to pass before merging**
     - ✅ **Require branches to be up to date before merging**
     - Add the status checks: `test`, `security-regression`, `fmt-check`, `lint`, `audit`
   - ✅ **Do not allow bypassing the above settings**
   - ❌ Leave **Allow force pushes** unchecked
   - ❌ Leave **Allow deletions** unchecked
5. Click **Save changes**.

> **Note:** These settings apply to all contributors including administrators. If you need to make an emergency hotfix directly to `main`, temporarily disable the rule, apply the fix, then re-enable it and document the exception in the PR or commit message.

---

## Branching Strategy

All work happens in short-lived topic branches that target `main`.

| Prefix | Purpose | Example |
| ------ | ------- | ------- |
| `feature/` | New functionality | `feature/delegation-support` |
| `fix/` | Bug fixes | `fix/double-vote-edge-case` |
| `docs/` | Documentation only | `docs/update-lifecycle-diagram` |
| `test/` | New or improved tests | `test/quorum-boundary-cases` |
| `chore/` | Maintenance, tooling, CI | `chore/bump-soroban-sdk` |
| `security/` | Security fixes | `security/reinit-guard` |
| `refactor/` | Code restructuring without behaviour change | `refactor/storage-helpers` |

**Rules:**

- Branch from the latest `main`.
- Keep branches focused — one logical change per branch.
- Delete the branch after it is merged.
- Do not commit directly to `main`; all changes must go through a pull request.

---

## Commit Messages

Follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```text
<type>(<optional scope>): <short summary in lower case>

<optional body — explain the why, not the what>
```

**Types:**

| Type | When to use |
| ---- | ----------- |
| `feat` | New feature or contract function |
| `fix` | Bug fix |
| `docs` | Documentation changes only |
| `test` | Adding or updating tests |
| `refactor` | Code change that neither fixes a bug nor adds a feature |
| `chore` | Build scripts, CI, dependencies, tooling |
| `security` | Security-related fixes or hardening |
| `perf` | Performance improvement |

**Breaking changes:**

Append `!` after the type (and optional scope) to flag a breaking change:

```text
feat!: remove legacy cast_vote_v1 endpoint

refactor(storage)!: rename admin key — existing deployments must re-deploy
```

For a more detailed explanation, add a `BREAKING CHANGE:` footer in the
commit body:

```text
feat!: change vote weight precision from i64 to i128

BREAKING CHANGE: stored vote weights are now i128. Any off-chain tooling
that reads raw ledger storage must be updated before upgrading.
```

Both forms are detected by the automated `changelog.yml` workflow and
surfaced under a prominent **⚠️ BREAKING CHANGES** heading in the
generated `CHANGELOG.md` entry.

**Examples:**

```text
feat: add delegation support to governance contract

fix(cast_vote): prevent double-vote across proposal lifecycle

test: add quorum boundary edge cases to prop_tests

chore: upgrade soroban-sdk to 22.1.0

docs(lifecycle): clarify abstain vote quorum behaviour

feat!: remove deprecated cast_vote_v1 — use cast_vote_v2

feat(token)!: change balance type to i128

BREAKING CHANGE: i64 balances are no longer accepted; migrate
existing token balances before deploying this version.
```

**Rules:**

- Summary line ≤ 72 characters, lower case, no trailing period.
- Use the imperative mood: "add", "fix", "remove" — not "added" or "fixes".
- Reference the relevant issue in the body when applicable: `Closes #52`.
- Always use `!` and/or a `BREAKING CHANGE:` footer for any commit that
  changes a public interface, storage layout, or event schema in a way
  that requires action from deployers or consumers.

**Automated CHANGELOG generation:**

On every version tag push (`v*.*.*`) the `changelog.yml` GitHub Actions
workflow:

1. Collects all conventional commits since the previous tag.
2. Categorises them into Added / Changed / Removed / Fixed / Security
   sections based on commit type.
3. Highlights breaking changes under a `⚠️ BREAKING CHANGES` heading.
4. Opens a pull request that updates `CHANGELOG.md` and auto-merges
   once required checks pass.

This means **you do not need to manually edit `CHANGELOG.md`** for a
release — just write conventional commits and push a version tag.  The
only manual entry required is updating the `[Unreleased]` section for
user-visible changes while a feature is in development (as noted in the
PR checklist).

---

## Development Workflow

### Running tests

```bash
# Run the full test suite (unit + property-based)
make test

# Run tests for a single crate
cargo test -p votechain-governance
cargo test -p votechain-token

# Run a specific test by name
cargo test test_cast_vote_and_finalise_passed

# Show println!/dbg! output from passing tests
cargo test -- --nocapture
```

### Running Tests by Area

The repository contains several independent areas, each with its own test
runner. Run the commands below from the repository root unless a `cd` is shown.
For environment setup (Rust toolchain, Node.js, Playwright browsers, etc.) see
[`docs/GETTING_STARTED.md`](docs/GETTING_STARTED.md).

#### Contracts (Rust / Soroban)

**Prerequisites:** Rust stable toolchain and the `wasm32-unknown-unknown` target
(`rustup target add wasm32-unknown-unknown`).

```bash
# All contract crates (unit + property-based tests)
cargo test

# A single contract crate
cargo test -p votechain-governance
cargo test -p votechain-token
```

#### Backend (Vitest)

**Prerequisites:** Node.js 18+ and installed dependencies (`cd backend && npm ci`).

```bash
# Run the backend test suite
cd backend && npm test

# Or invoke Vitest directly
cd backend && npx vitest run
```

#### Frontend (Vitest)

**Prerequisites:** Node.js 18+ and installed dependencies (`cd frontend && npm ci`).

```bash
# Run the frontend unit test suite
cd frontend && npm test

# Or invoke Vitest directly
cd frontend && npx vitest run
```

#### Playwright end-to-end tests

**Prerequisites:** Node.js 18+, installed frontend dependencies
(`cd frontend && npm ci`), and Playwright browsers
(`cd frontend && npx playwright install`).

```bash
# Run the Playwright e2e suite
cd frontend && npx playwright test
```

#### Indexer end-to-end tests

**Prerequisites:** Node.js 18+ and installed indexer dependencies
(`cd indexer && npm ci`).

```bash
# Run the indexer e2e suite
cd indexer && npm run test:e2e
```

#### Fuzz tests

**Prerequisites:** `cargo-fuzz` (`cargo install cargo-fuzz`) and a nightly
toolchain (`rustup toolchain install nightly`). Replace `<target>` with a fuzz
target name from `fuzz/fuzz_targets/`.

```bash
# List available fuzz targets
cargo fuzz list

# Run a specific fuzz target
cargo fuzz run <target>
```

### Formatting and linting

```bash
# Auto-format all source files (run before every commit)
make fmt

# Check formatting without modifying files (same check CI runs)
make fmt-check

# Run Clippy and fail on any warning (same check CI runs)
make lint
```

### Building WASM contracts

```bash
# Compile both contracts to optimised WASM
make build

# Alternatively, use the Stellar CLI directly
stellar contract build
```

Built WASM files are written to `target/wasm32-unknown-unknown/release/`.

### Contract standards

Every contribution to the contract crates must follow these invariants or the CI will fail:

- `#![no_std]` — all contract crates are `no_std`.
- No floating-point arithmetic — all vote weights and balances use `i128`.
- Every state-changing function must emit the corresponding on-chain event.
- Every new public function requires at least one test in `test.rs`.
- `cargo fmt --check` and `cargo clippy -- -D warnings` must pass cleanly.
- `cargo audit` must report zero advisories.

### Observability and logging

When adding or changing logging, metrics, or tracing, follow the consolidated
guide in [`docs/observability.md`](docs/observability.md). It covers:

- **Log formats** — structured log fields and levels used across services.
- **Metric names** — the canonical metric names and labels to emit.
- **Traces** — span naming and propagation conventions.
- **Request-id correlation** — a worked example of correlating a single
  request id across services.

---

## Architecture Decision Records

An Architecture Decision Record (ADR) captures a significant choice made during development — the context, what was decided, and the trade-offs accepted. ADRs live in [`docs/adr/`](docs/adr/).

### When an ADR is required

Write an ADR whenever a change involves **significant trade-offs** that future contributors should understand. Use this rule of thumb:

> If a reviewer might ask "why did you do it this way?" and the answer is longer than a commit message, write an ADR.

Concrete triggers:
- Choosing between two or more viable technical approaches
- Changing a core data structure, storage tier, or contract interface
- Introducing a new external dependency or protocol
- Deprecating or replacing an existing architectural pattern
- Any security-sensitive design choice

You do **not** need an ADR for: bug fixes, test additions, documentation updates, tooling bumps, or refactors that preserve observable behavior.

### ADR template

Copy [`docs/adr/TEMPLATE.md`](docs/adr/TEMPLATE.md) and name your file `ADR-NNN-short-title.md`, where `NNN` is the next sequential number. Fill in all sections and set the status to `Proposed`.

### Review process

1. Open a PR with the new ADR file and a summary of the decision in the PR description.
2. Link the ADR from [`docs/adr/README.md`](docs/adr/README.md).
3. Discussion happens in the PR. Once consensus is reached, update the status to `Accepted` before merging.
4. If a later decision supersedes this ADR, mark the old one `Superseded by ADR-NNN` rather than deleting it.

### Examples

Two good ADRs to read for reference:

- **Simple decision — [ADR-001: Use Stellar Soroban as the smart contract platform](docs/adr/ADR-001-stellar-soroban-platform.md):** A concise record selecting the contract platform with clear reasoning and consequences. Good template for single-choice decisions.
- **Complex decision — [ADR-006: Instance vs persistent storage tier assignment](docs/adr/ADR-006-instance-vs-persistent-storage.md):** Documents a nuanced trade-off with performance, cost, and correctness implications. Good template for decisions with multiple interacting factors.

### CI warning for large contract changes

A CI check warns when a PR adds a new function larger than 50 lines to `contracts/governance/src/lib.rs` without including a new ADR file. This is a **warning, not a failure** — it is a prompt to consider whether the change warrants documentation, not a hard block. If the change genuinely does not need an ADR, note that in the PR description.

---

## Pull Request Process

1. **Open a draft PR early** if you want feedback on the approach before the implementation is complete.
2. **Fill in the PR template** — describe the change, link the issue, and check every box in the checklist.
3. **Keep PRs small and focused.** A PR that fixes one thing is easier to review and faster to merge than one that fixes five.
4. **Resolve all CI failures before requesting review.** Do not ask reviewers to look at a red build.
5. **Respond to review comments** within a reasonable time. If a thread is resolved by a code change, mark it resolved.
6. Squash or clean up noisy "fixup" commits before the final merge.

### PR checklist

- [ ] `make fmt` run locally
- [ ] `make test` passes
- [ ] `make lint` passes
- [ ] `cargo test security_regression_tests` passes
- [ ] Security-relevant changes extend `security_regression_tests.rs` (see [Security Regression Tests](#security-regression-tests))
- [ ] Any new flaky test is quarantined in `.github/flaky-tests.yml` with an owner and deadline
- [ ] Events emitted for every state-changing operation
- [ ] New public functions have tests
- [ ] `README.md` updated if observable behaviour changed
- [ ] `CHANGELOG.md` `[Unreleased]` section updated for user-visible changes

---

## Code Review Expectations

**For authors:**

- A PR description should make it easy for reviewers to understand *why* the change is needed, not just *what* changed.
- Annotate non-obvious design choices with inline comments or PR comments so reviewers don't have to reverse-engineer your reasoning.
- Be receptive to feedback — a requested change is a conversation, not a rejection.

**For reviewers:**

- Every PR targeting `main` requires at least **one approving review** from a maintainer before merge.
- Check that:
  - The logic is correct and the new/changed code is tested.
  - All state-changing functions emit the appropriate event.
  - No `f32`/`f64` arithmetic is introduced.
  - The `no_std` constraint is preserved.
  - Error variants are descriptive and match the existing `ContractError` style.
  - The PR checklist has been completed.
- Distinguish between blocking concerns (must fix) and suggestions (nice to have) when leaving comments.
- Approve once all blocking concerns are addressed; do not block a merge on optional style preferences.

---

## Documenting Security Findings

Security vulnerabilities must be reported privately before their technical
details are added to a public issue, pull request, or document. Follow the
responsible disclosure process in [SECURITY.md](SECURITY.md); do not publish an
unfixed vulnerability or proof of concept in this repository.

After maintainers approve public documentation as part of coordinated
disclosure:

1. Copy [`docs/security/SEC-TEMPLATE.md`](docs/security/SEC-TEMPLATE.md) and
  replace its placeholders. The template covers findings, audits, analyses,
  and security controls; mark irrelevant sections as `Not applicable` rather
  than inventing details.
2. Use the filename `SEC-NNN-short-title.md` and title `SEC-NNN: Short title`.
  Coordinate the next identifier with maintainers before publishing. Existing
  records include historical identifier collisions, so do not infer the next
  number from filenames alone.
3. Record the affected components, date, status, severity (or why it is not
  applicable), analysis, remediation, verification, and references. Distinguish
  confirmed impact from assumptions and residual risk.
4. Link the fixing pull request or advisory and add regression-test or audit
  evidence where applicable. Do not include credentials, private data, or
  exploit instructions that remain sensitive.

Use the template for new SEC records and keep existing records' shared metadata
consistent with it when updating them.

---

## Security Regression Tests

Every fixed security issue must be locked in by a regression test so it can
never silently return. These tests live in a dedicated suite that runs as a
**required CI job** — a failing security regression test blocks merge.

### Where the tests live

| Crate | File |
| ----- | ---- |
| `votechain-governance` | `contracts/governance/src/security_regression_tests.rs` |
| `votechain-token` | `contracts/token/src/security_regression_tests.rs` |

The module is declared from the crate's `lib.rs` (or `test.rs`) under
`#[cfg(test)]`. Keep security regression tests out of the general unit-test
files so the suite can be run and reviewed in isolation.

### Convention: one block per documented vulnerability

Each documented vulnerability gets **exactly one clearly delimited block** in
`security_regression_tests.rs`, in this shape:

```rust
// ---------------------------------------------------------------------------
// SEC-NNN: <short title of the vulnerability>
// Regression test for the fix in <PR / commit reference>.
// ---------------------------------------------------------------------------
#[test]
fn sec_nnn_<short_description>() {
    // Arrange: reproduce the exact pre-fix conditions.
    // Act: perform the operation that used to be exploitable.
    // Assert: the exploit is rejected / the invariant holds.
}
```

Rules:

- The block header must reference the matching `SEC-NNN` record in
  `docs/security/` (see [Documenting Security Findings](#documenting-security-findings)).
- The test name is prefixed with `sec_nnn_` so failures are immediately
  traceable to a finding.
- Reproduce the **original** attack or edge case — do not just re-test the
  happy path of the new code.
- Assert on the specific error variant or state invariant that the fix
  guarantees, not merely that the call did not panic.
- Do not delete or weaken an existing block; if a fix changes behaviour,
  update the block and explain why in the PR description.

### Running the suite locally

```bash
# Run the security regression suite for all crates
cargo test security_regression_tests

# Run it for a single crate
cargo test -p votechain-governance security_regression_tests
cargo test -p votechain-token security_regression_tests

# Run a single regression test
cargo test sec_nnn_short_description
```

The same command is executed by the `security-regression` job in
`.github/workflows/ci.yml`, which is a required status check on `main`.

### Reviewer guidance

Reviewers **must** require an extension to `security_regression_tests.rs`
whenever a PR touches security-relevant code, including:

- authentication / authorization checks (admin, role, signer validation)
- initialization and re-initialization guards
- arithmetic that affects balances, vote weights, or quorum thresholds
- storage key handling, TTL/expiry logic, or cross-contract calls
- input validation on public contract entry points

If a PR changes such code without adding or updating a regression test block,
request the test before approving. If the change genuinely cannot be exercised
by a regression test, ask the author to justify that in the PR description.

---

## Flaky Tests: Quarantine and Retry Policy

Tests that fail intermittently without a code change are **flaky**. They erode
trust in CI, so VoteChain handles them explicitly rather than ignoring red
builds.

### Retry policy

CI retries genuinely transient test failures **once**. A test that fails on the
first attempt and passes on the retry is reported as a flaky failure in the job
summary so it is visible, not hidden. A test that fails both attempts fails the
job as usual.

Retries are only for transient infrastructure noise (network, runner
scheduling, timeouts). They are **not** a way to mask a real bug — if a test
fails on retry, fix it or quarantine it.

### Quarantine manifest

Known-flaky tests are recorded in `.github/flaky-tests.yml` at the repository
root. Each entry requires an **owner** and a **fix deadline**:

```yaml
# .github/flaky-tests.yml
quarantined:
  - test: test_concurrent_vote_settlement
    crate: votechain-governance
    owner: "@alice"
    deadline: "2025-09-30"
    issue: "#612"
    reason: "Intermittent ledger timestamp ordering under parallel test runs"
```

| Field | Required | Description |
| ----- | -------- | ----------- |
| `test` | ✅ | Exact test function name |
| `crate` | ✅ | Cargo package the test belongs to |
| `owner` | ✅ | GitHub handle of the person responsible for fixing it |
| `deadline` | ✅ | ISO date (`YYYY-MM-DD`) by which the test must be fixed or removed |
| `issue` | ✅ | Tracking issue number for the backlog item |
| `reason` | ✅ | One-line description of the observed flakiness |

### Adding a quarantine entry

1. Open (or find) a tracking issue describing the flakiness.
2. Add an entry to `.github/flaky-tests.yml` with an owner and a deadline no
   more than **30 days** out.
3. In the same PR, mark the test `#[ignore]` with a comment pointing at the
   manifest entry, or leave it enabled if the retry policy is sufficient —
   state which in the PR description.
4. CI reports every quarantined test as a **backlog item** in the job summary
   and fails the job if any entry is past its `deadline`.

### Removing a quarantine entry

Once the underlying cause is fixed:

1. Remove the entry from `.github/flaky-tests.yml`.
2. Remove the `#[ignore]` attribute (if present) and confirm the test passes
   reliably across several CI runs.
3. Close the tracking issue and reference it in the PR.

Quarantine is a temporary state, not a permanent home. Entries past their
deadline are treated as CI failures until they are fixed or the deadline is
explicitly renegotiated with a maintainer.

## Reporting Bugs

**Security vulnerabilities** — do **not** open a public issue. Follow the responsible disclosure process in [SECURITY.md](SECURITY.md).

**Regular bugs** — open a GitHub Issue using the [bug report template](.github/ISSUE_TEMPLATE/bug_report.yml). Include:

- A short, clear title describing the unexpected behaviour.
- The function or contract that exhibits the bug.
- Steps to reproduce (minimal Rust test case preferred).
- Expected behaviour vs. actual behaviour.
- Soroban SDK version and Rust toolchain version (`rustc --version`).

Pull requests that fix bugs are welcome alongside or instead of an issue.

---

## License

By contributing you agree that your contributions will be licensed under the [Apache 2.0 License](LICENSE).

---

## Updating test snapshots

Snapshot tests in `contracts/*/test_snapshots/test/` record the full Soroban
ledger state (events, auth, storage) after each test run.  CI fails if the
committed snapshots differ from what the current code produces.

### When to update snapshots

Update snapshots whenever you intentionally change an event structure, add a
new event field, or rename a symbol. **Never** update snapshots to silence an
unexpected failure — investigate the root cause first.

### How to update

```bash
# Regenerate all snapshots
SOROBAN_TEST_SNAPSHOT_UPDATE=1 cargo test

# Or regenerate snapshots for a single contract
SOROBAN_TEST_SNAPSHOT_UPDATE=1 cargo test -p votechain_governance
SOROBAN_TEST_SNAPSHOT_UPDATE=1 cargo test -p votechain_token

# Review every changed snapshot file before committing
git diff contracts/*/test_snapshots/
```

Commit the updated JSON files together with your code change so reviewers can
see exactly what the event shape change looks like.

## Updating visual regression baselines

Visual regression tests in `frontend/e2e/visual-regression.spec.ts` compare
rendered screenshots against committed PNG baselines in
`frontend/e2e/snapshots/`. CI fails when the rendered output differs from the
baseline.

### When to update

Update baselines when you intentionally change the UI — layout, colour,
component redesign, or any other deliberate visual modification. **Never** run
this workflow to silence an unexpected failure — investigate the root cause
first.

### How to trigger

1. Go to **GitHub Actions → Update Visual Regression Baselines**.
2. Click **Run workflow**.
3. Choose the target `browser` (default: `chromium`). If your change affects
   all browsers, run the workflow three times — once per browser.

The workflow re-runs the visual regression spec with `--update-snapshots`,
commits the updated PNGs with the message
`chore(visual): update visual regression baselines [skip ci]`, and pushes them
back to your branch automatically.

### Reviewing the diff

Once the workflow completes, review the snapshot diff in your pull request to
confirm that only the pixels you intended to change were affected.

