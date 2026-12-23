# Security Policy

## Supported Versions

| Version | Supported |
|--------:|:---------:|
| `main`  | ✅ |

Fixes are applied to `main` first. If you are running a fork or a pinned commit, please still report — we will coordinate disclosure with you.

---

## Vulnerability Disclosure Policy

This section is the authoritative statement of how we handle security reports. The
[Responsible Disclosure](#responsible-disclosure), [Contact](#contact),
[Response SLA](#response-sla) and [Incident Response](#incident-response) sections
below are part of this policy and must be read together with it.

### Reporting channels

| Channel | Details | Expected first response |
|---------|---------|-------------------------|
| Email | **security@votechain.dev** (monitored by maintainers) | ≤ 48 hours |
| GitHub Private Advisory | [GitHub Security Advisories](https://github.com/veracindarella/votechain-contracts/security/advisories/new) — confidential, no email required | ≤ 48 hours |

Reports are handled confidentially by the maintainers. We will never ask you to
disclose a working exploit publicly, and we will not share your report outside the
maintainer team without your consent.

### Acknowledgement and triage SLA

| Milestone | Target |
|-----------|--------|
| Acknowledgement of the report | **≤ 48 hours** |
| Triage and severity assignment (shared with the reporter) | **≤ 7 days** |
| Patch — Critical (loss of funds, vote forgery, governance takeover) | **≤ 30 days** |
| Patch — High | **≤ 60 days** |
| Patch — Medium / Low | Next scheduled release |
| Status updates during remediation | At least every 7 days |

If you do not receive an acknowledgement within 48 hours, please follow up through
the other channel listed above.

### Embargo process

1. **Private report.** The vulnerability is reported privately through one of the
   channels above. It must **not** be filed as a public GitHub Issue, and no
   proof-of-concept, exploit code, or write-up may be published while the embargo
   is in effect.
2. **Embargo period.** The report is under embargo from the moment it is received.
   During the embargo the maintainers work on the fix privately (for example in a
   GitHub Security Advisory fork) and keep the reporter informed at least every
   7 days.
3. **Coordinated disclosure date.** We agree a disclosure date with the reporter,
   normally shortly after the patched release is published. The **default maximum
   embargo is 90 days from the date of the report**; if a fix cannot be shipped
   within that window we will explain why and agree an extension with the reporter
   in writing.
4. **No premature public disclosure.** Neither the maintainers nor the reporter
   publish details, a public issue, or a PoC before the fix is released, unless
   both parties agree otherwise (for example if an exploit is already observed in
   the wild, in which case we follow the [Incident Response](#incident-response)
   procedure).
5. **Release and credit.** Once the fix is released we publish a GitHub Security
   Advisory and a CHANGELOG entry, and credit the reporter in the
   [Hall of Fame](#hall-of-fame--acknowledgements) and release notes — unless the
   reporter asks to remain anonymous.
6. **Early disclosure by the reporter.** If the reporter intends to disclose before
   the agreed date, we ask that they notify us first so we can coordinate; we will
   not take action against reporters who follow this policy in good faith.

### Already-disclosed issues

Issues that have been disclosed and fixed are tracked in
[`docs/security/known-issues.md`](docs/security/known-issues.md), together with the
version in which each fix shipped. Please check that file before reporting — if an
issue is already listed there, no new report is needed.

---

## Responsible Disclosure

Please **do not** open a public GitHub Issue for security vulnerabilities. Public disclosure before a fix is available puts all users at risk.

Follow this process instead (see the [Vulnerability Disclosure Policy](#vulnerability-disclosure-policy) above for the full embargo rules):
=======

1. **Report privately** using one of the contact methods below.
2. We **acknowledge your report within 48 hours**.
3. We **triage and assign a severity within 7 days** and share our assessment with you.
4. We **ship a patch within 30 days for critical issues** (see the SLA table for other severities).
5. We agree a coordinated disclosure date with you, typically after the fix is released.
6. You are credited in the [Hall of Fame](#hall-of-fame--acknowledgements) and release notes unless you prefer to remain anonymous.

---

## Contact

| Method | Details | Expected first response |
|--------|---------|-------------------------|
| Email | **security@votechain.dev** (monitored by maintainers) | ≤ 48 hours |
| GitHub Private Advisory | [GitHub Security Advisories](https://github.com/veracindarella/votechain-contracts/security/advisories/new) — confidential, no email required | ≤ 48 hours |

If you receive no acknowledgement within 48 hours, please follow up via the other channel.

When reporting, please include:

- A clear description of the vulnerability and its potential impact
- Steps to reproduce or a proof-of-concept (PoC)
- Affected component(s) — contract name, function, file path, commit hash
- Any suggested mitigation or patch (optional but appreciated)

### Encrypting sensitive reports

For sensitive details (working exploits, private data), encrypt your report:

- **Preferred:** use a GitHub Private Advisory — its content is visible only to maintainers and you.
- **PGP email:** request the current PGP public key by emailing security@votechain.dev with the subject `PGP key request` (no vulnerability details). Confirm the fingerprint with a maintainer through a second channel (for example a GitHub Private Advisory) before use, then encrypt:

  ```bash
  gpg --import votechain-security.asc
  gpg --encrypt --armor --recipient security@votechain.dev report.md
  ```

  Attach `report.md.asc` to your email. Never send private keys or seed phrases, even encrypted.

---

## Response SLA

| Milestone | Target |
|-----------|--------|
| Acknowledgement | **≤ 48 hours** |
| Triage & severity assignment | **≤ 7 days** |
| Patch — Critical (loss of funds, vote forgery, governance takeover) | **≤ 30 days** |
| Patch — High | ≤ 60 days |
| Patch — Medium / Low | Next scheduled release |
| Status updates during remediation | At least every 7 days |
| Coordinated public disclosure | Agreed with reporter, typically after the fix is released (default max embargo: 90 days from report — see [Embargo process](#embargo-process)) |

---

## Dependency Vulnerability Triage (Dependabot)

Dependabot is configured in `.github/dependabot.yml`. Alerts and automated pull requests are triaged using the following policy.

### Severity labelling

Every Dependabot alert is labelled by severity so it can be filtered and tracked:

| Severity | Label |
|----------|-------|
| Critical | `security`, `dependabot`, `severity:critical` |
| High | `security`, `dependabot`, `severity:high` |
| Medium | `security`, `dependabot`, `severity:medium` |
| Low | `security`, `dependabot`, `severity:low` |

Labels are applied automatically by the triage workflow (`.github/workflows/dependabot-triage.yml`) and may be adjusted by a maintainer if the advisory is re-scored.

### Ownership

- **Critical** advisories are auto-assigned to the repository security owner (`@veracindarella`) so they are never left unowned.
- **High** advisories are assigned to the maintainer on rotation during the weekly triage review.
- **Medium / Low** advisories are tracked in the dependency backlog and picked up in the normal release cycle.

### Remediation SLA

| Severity | Target remediation |
|----------|--------------------|
| Critical | **≤ 7 days** from alert |
| High | **≤ 30 days** from alert |
| Medium | **≤ 60 days** from alert |
| Low | Next scheduled release |

If an advisory cannot be remediated within its SLA (for example, no patched version exists upstream), the maintainer records the rationale on the alert, applies a documented mitigation or accepted-risk note, and re-evaluates at the next triage review.

---

## Incident Response

When a vulnerability is confirmed or an exploit is observed on a live deployment:

1. **Contain** — the admin calls `pause` on affected contracts to halt proposal creation and voting.
2. **Assess** — identify affected deployments, proposals and funds; preserve on-chain evidence (transaction hashes, events).
3. **Remediate** — develop and review the fix privately (GitHub Security Advisory fork); add regression tests.
4. **Recover** — deploy the fix via the [upgrade procedure](docs/upgrading.md), then `unpause`.
5. **Communicate** — publish a GitHub Security Advisory and CHANGELOG entry; notify integrators. If the incident was reported under embargo, coordinate the disclosure date with the reporter as described in the [Embargo process](#embargo-process).
6. **Record** — add the disclosed issue and its fix version to [`docs/security/known-issues.md`](docs/security/known-issues.md).
7. **Review** — publish a post-mortem within 14 days of resolution.

---

## Scope

### In scope

- `contracts/governance/**` — proposal creation, voting, finalisation, execution, cancellation
- `contracts/token/**` — governance token minting, balances, transfers
- Contract logic errors: state transitions, quorum/tally calculation, access control, delegation
- Build and CI tooling that could affect contract correctness (`scripts/`, `.github/workflows/`)
- `frontend/`, `backend/` and `indexer/` code in this repository

### Out of scope

- Third-party dependencies and upstream toolchains (Rust, Soroban SDK, Stellar Core) — please report those to the respective upstream projects
- Social engineering, phishing, or physical attacks
- Denial-of-service attacks that rely on unrealistic network-level assumptions outside the Soroban execution model
- Issues in forks or unofficial deployments not maintained by this repository

---

## Audit & Compliance

### Public API Penetration Testing

The public REST API is covered by a dedicated penetration test plan: [docs/security/pen-test-plan.md](docs/security/pen-test-plan.md).

- **Scope:** authentication and authorisation, rate limiting, injection (SQL/NoSQL/command/template), SSRF, and CORS configuration.
- **Tooling:** documented in the plan (automated scanners plus manual testing).
- **Schedule:** a pre-mainnet test before any production launch, followed by recurring tests (at least annually and after significant API changes).
- **Findings:** every finding is tracked as a GitHub Issue with a named owner, a severity rating, and a remediation deadline aligned with the [Response SLA](#response-sla). Findings that are not yet public are tracked privately via a GitHub Security Advisory until disclosure.

---

## Bug Bounty

This project **does not currently operate a paid bug bounty program**.

We recognise and publicly credit all valid security reports in release notes. If a bounty program is introduced in the future, this document will be updated with program rules, payout ranges, and a link to the bounty platform.

---

## Hall of Fame / Acknowledgements

We thank the following people for responsibly disclosing security issues:

| Reporter | Issue | Date |
|----------|-------|------|
| _Your name here_ | — | — |

Reporters are added here (with their permission) once the fix is released.

---

## Security Design Notes

Key security properties of the contracts:

- `cast_vote` calls `require_auth()` — votes cannot be forged by a third party
- Double-vote prevention via a persistent `HasVoted(proposal_id, voter)` storage key
- Vote weight equals the voter's token balance at the time of the vote — no snapshot manipulation
- Only the designated admin address can execute or cancel proposals
- Quorum is enforced at finalisation — proposals cannot pass silently with low turnout
- All token amounts use `i128` — no floating-point arithmetic or rounding errors

---

## SEC-014 — Event Schema Audit (OWASP Information Leakage Review)

**Date:** 2026-04-29  
**Reviewer:** automated + manual  
**Finding:** ✅ No sensitive information leakage detected

### Event schema

| Event topic  | Topic args    | Data payload                              | Assessment |
|-------------|---------------|-------------------------------------------|------------|
| `"init"`    | —             | `admin: Address`                          | ✅ Minimal — admin is a public role |
| `"created"` | `id: u64`     | `proposer: Address`                       | ✅ Minimal — proposal creation is a public act |
| `"vote"`    | `id: u64`     | `(voter: Address, vote: Vote, weight: i128)` | ✅ Necessary for governance auditability; token balances used as vote weights are intentionally public |
| `"final"`   | `id: u64`     | `(state: ProposalState, execute_after: u64)` | ✅ Minimal — outcome and earliest execution timestamp |
| `"executed"` | `id: u64`    | `()`                                      | ✅ Empty — no data exposed |
| `"cancelled"` | `id: u64`   | `()`                                      | ✅ Empty — no data exposed |
| `"qupdate"` | `id: u64`     | `new_quorum: i128`                        | ✅ Quorum is a public governance parameter |
| `"admxfer"` | —             | `(old_admin: Address, new_admin: Address)` | ✅ Admin addresses are public roles |
| `"paused"`  | —             | `admin: Address`                          | ✅ Pause actor is a public accountability record |
| `"unpaused"` | —            | `admin: Address`                          | ✅ Same as above |

### OWASP alignment

- **A3 – Sensitive Data Exposure**: No private keys, seeds, internal counters, or raw storage indices are emitted. All emitted values are either public governance state or addresses that are inherently visible on-chain.
- **A6 – Security Misconfiguration**: Topic symbols use short 7-character identifiers — no disambiguation ambiguity between event types.
- **Data minimisation**: Each event carries only data required for off-chain indexers to reconstruct governance state. No redundant fields are present.

### Conclusion

All emitted events satisfy the principle of minimal disclosure. No remediation required.
