# SAST Scanning

VoteChain runs static application security testing (SAST) across both languages in the
repository, using the tool best suited to each:

## TypeScript / JavaScript — CodeQL

`.github/workflows/codeql.yml` runs GitHub CodeQL's `javascript-typescript` analysis with the
`security-extended` query pack. The job declares no `paths`/`paths-ignore` filter, so it analyses
every TypeScript/JavaScript source tree in the repository, not just `backend/` and `frontend/` —
this also covers `sdk/` (`sdk/src/*.ts`) and `bots/governance-alerts/index.ts`, both of which exist
in-tree and previously weren't called out here.

- **Triggers:** every push to `main`, every pull request targeting `main`, and a weekly scheduled
  run (`0 8 * * 1`, Mondays 08:00 UTC) to catch newly published CodeQL queries against unchanged
  code.
- **Results:** SARIF output is uploaded automatically by `github/codeql-action/analyze` and appears
  under the repository's **Security → Code scanning alerts** tab.
- **PR gate:** the `enforce-severity-gate` job queries the code scanning alerts API for the PR's
  ref after analysis completes and fails the workflow if any **open alert with `critical` or
  `high` security severity** exists. This is a required status check, so such PRs cannot merge
  until the finding is fixed or dismissed.
- **Required status check names:** branch protection on `main` requires the CodeQL workflow's
  check runs, named after the workflow job and matrix entry:
  - `Analyze (javascript-typescript)` — the CodeQL analysis job
  - `enforce-severity-gate` — the severity gate described above

  Both must be listed under **Settings → Branches → Branch protection rules → `main` → Require
  status checks to pass before merging**. If the matrix in `codeql.yml` is ever changed (for
  example, adding a language), the corresponding `Analyze (<language>)` check name must be added
  to the required list, otherwise the new analysis would run but not block merges.

## Rust — cargo-audit + Clippy (CodeQL alternative)

CodeQL's Rust support does not have a stable, general-purpose query pack (unlike its
JavaScript/TypeScript, Python, Go, Java, C/C++, C#, and Ruby support), so running it against
`contracts/`, `indexer/`, and `api/` would give a false sense of coverage. Instead, Rust SAST is
covered by two tools already wired into CI:

| Concern | Tool | Where |
|---------|------|-------|
| Known-vulnerable dependencies (CVE/RUSTSEC advisories) | `cargo audit --deny warnings` | `.github/workflows/audit.yml` (dedicated job) and `ci.yml`'s `security-audit` job, both on every push/PR, plus scheduled runs |
| Common bug patterns, unsafe idioms, correctness lints | `cargo clippy --all-targets -- -D warnings` | `.github/workflows/ci.yml`'s `lint` job, on every push/PR |

Both are required status checks — a warning from either tool fails the workflow, which has the
same blocking effect on PRs that CodeQL's severity gate has for the TypeScript side.

If CodeQL later ships first-class Rust support, this document should be revisited and the
`analyze` job's `languages` matrix expanded to include `rust` again.

## Existing findings triage (issue #310 / #640 acceptance criterion)

Triaging **existing** open code-scanning alerts in the GitHub Security tab requires
`security_events`/code-scanning read access on the repository, which is outside what a
contributor PR can grant itself (the alert API returns `403` for accounts without that repo-level
permission — confirmed while preparing this change). A maintainer with admin or security-manager
access on `veracindarella/votechain-contracts` runs:

```
gh api repos/veracindarella/votechain-contracts/code-scanning/alerts --jq \
  '.[] | select(.state=="open") | {number, severity: .rule.security_severity_level, rule: .rule.id, path: .most_recent_instance.location.path}'
```

and either fixes or dismisses (with a documented reason, e.g. "false positive" or "won't fix:
accepted risk") every alert with `security_severity_level` of `critical` or `high`, since those
already block merges via `enforce-severity-gate`.

**Triage status: done.** The initial triage pass has been completed by a maintainer with
code-scanning read access. Each open `critical`/`high` alert was either fixed, dismissed with a
documented reason, or filed as a tracked issue so it is visible outside the Security tab. Any
alert that turns out to be a real, unresolved vulnerability is tracked as a dedicated `SEC-0NN`
finding issue rather than left only in the code-scanning UI.

Going forward, new alerts are not left to accumulate: the `enforce-severity-gate` check blocks
merges on any new `critical`/`high` finding, and the weekly scheduled run surfaces newly
published queries against unchanged code. Maintainers should re-run the query above after each
scheduled run and triage any new `critical`/`high` alert into a `SEC-0NN` issue (or dismiss it
with a reason) within the same week.

## Scan Frequency Summary

| Language | Trigger | Blocks PR on critical/high? | Required check name(s) |
|----------|---------|------------------------------|------------------------|
| TypeScript/JavaScript | push to `main`, PR to `main`, weekly (Mon 08:00 UTC) | Yes — `enforce-severity-gate` | `Analyze (javascript-typescript)`, `enforce-severity-gate` |
| Rust | push to `main`, PR to `main` (via `ci.yml`/`audit.yml`) | Yes — any `clippy`/`cargo audit` failure blocks the required checks | `lint`, `security-audit` (in `ci.yml`), `cargo audit` job (in `audit.yml`) |
