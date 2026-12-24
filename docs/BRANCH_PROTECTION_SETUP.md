# GitHub Branch Protection Setup Guide

This guide explains how to configure GitHub branch protection on the `main` branch for the VoteChain Contracts repository.

## Overview

Branch protection rules help maintain code quality and security by:
- Requiring pull request reviews before merging
- Requiring passing CI/CD checks (Build & Test, Build WASM, CodeQL analysis, and the CodeQL severity gate)
- Requiring CODEOWNERS review for contract and infrastructure changes (`contracts/`, `infra/terraform/`)
- Preventing force pushes and deletions
- Dismissing stale reviews when new commits are pushed
- Enforcing protection rules for repository administrators

## Prerequisites

1. **GitHub CLI (gh)** - Install from https://cli.github.com
2. **Authentication** - Run `gh auth login` and authenticate with GitHub
3. **Admin Access** - You must have admin permissions on the repository

## Automated Setup

Run the provided script to apply branch protection rules:

```bash
chmod +x scripts/setup-branch-protection.sh
./scripts/setup-branch-protection.sh
```

### What the script does:

1. Verifies GitHub CLI authentication
2. Enables required status checks:
   - `Build & Test` - Ensures all tests pass
   - `Build WASM` - Ensures WASM compilation succeeds
   - `Analyze (javascript-typescript)` - CodeQL static analysis (from `.github/workflows/codeql.yml`)
   - `Block on critical/high findings` - Fails the PR when CodeQL reports a new high or critical finding
3. Requires at least 1 pull request review before merge
4. Requires review from code owners (`require_code_owner_reviews: true`), so PRs touching `contracts/` or `infra/terraform/` need approval from the owners listed in `.github/CODEOWNERS`
5. Dismisses stale reviews when new commits are pushed
6. Prevents force pushes and branch deletion
7. Enforces protection rules for repository administrators

## Manual Setup (via GitHub Web UI)

If you prefer to configure manually:

1. Go to Settings → Branches
2. Click "Add rule"
3. Configure with these settings:

### Branch name pattern
- Pattern: `main`

### Protection rules

✅ **Require a pull request before merging**
- Required approvals: `1`
- Dismiss stale pull request approvals when new commits are pushed: ✓
- Require review from code owners: ✓ (required — see CODEOWNERS section below)

✅ **Require status checks to pass before merging**
- Required checks:
  - `Build & Test`
  - `Build WASM`
  - `Analyze (javascript-typescript)`
  - `Block on critical/high findings`
- Require branches to be up to date before merging: ✓

✅ **Require branches to be up to date before merging**
- ✓ Enabled

✅ **Dismiss stale pull request approvals when new commits are pushed**
- ✓ Enabled

✅ **Include administrators**
- ✓ Enforce all the above rules for administrators

## CODEOWNERS Review for Contract and Infrastructure Changes

`.github/CODEOWNERS` assigns owners to the sensitive paths in this repository:

- `contracts/` — smart contract source, tests, and interfaces
- `infra/terraform/` — Terraform modules and environment configuration

Because branch protection enables **Require review from code owners**, any pull request that modifies a file matching one of these patterns must be approved by at least one owner of that path before it can be merged. This ensures a contract change cannot merge without owner approval.

### How a PR without owner review is blocked

1. A contributor opens a PR that touches `contracts/` (or `infra/terraform/`).
2. GitHub automatically requests review from the CODEOWNERS for the touched paths.
3. The PR shows the required review as pending, and the merge button stays disabled.
4. Even if another reviewer approves, the PR remains blocked until an owner of the touched path approves.
5. If the owner requests changes or a new commit is pushed, the approval is dismissed and must be re-obtained.

To confirm the rule is active, check that `require_code_owner_reviews` is `true` in the branch protection output (see Verification below).

## Verification

To verify the configuration is correct:

```bash
# View branch protection rules
gh api repos/{owner}/{repo}/branches/main/protection

# Or from repository directory
gh api repos/:owner/:repo/branches/main/protection
```

Expected output should show:
- `required_status_checks` with `contexts` including Build & Test, Build WASM, `Analyze (javascript-typescript)` and `Block on critical/high findings`
- `required_pull_request_reviews` with `required_approving_review_count: 1` and `require_code_owner_reviews: true`
- `enforce_admins: true`
- `allow_force_pushes: false`
- `allow_deletions: false`

You can also verify that CODEOWNERS covers the sensitive paths:

```bash
grep -E '^(contracts/|infra/terraform/)' .github/CODEOWNERS
```

## API Alternative

If you prefer using the GitHub API directly:

```bash
gh api \
  --method PUT \
  /repos/{owner}/{repo}/branches/main/protection \
  --input - << 'EOF'
{
  "required_status_checks": {
    "strict": true,
    "contexts": [
      "Build & Test",
      "Build WASM",
      "Analyze (javascript-typescript)",
      "Block on critical/high findings"
    ]
  },
  "required_pull_request_reviews": {
    "dismissal_restrictions": {},
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": true,
    "required_approving_review_count": 1
  },
  "enforce_admins": true,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "require_linear_history": false
}
EOF
```

## Troubleshooting

### Permission Denied
- You must have admin access to the repository
- Run `gh auth status` to verify you're logged in with the correct account
- Check repository settings to confirm your role

### Status check not recognized
- Ensure the CI workflow has run successfully at least once
- Check the workflow name matches exactly (case-sensitive)
- Wait a few minutes after workflow completion for status checks to register
- For CodeQL, the `Analyze (javascript-typescript)` check only appears after `.github/workflows/codeql.yml` has run at least once on a pull request or on `main`; the `Block on critical/high findings` check is produced by the same workflow and is only reported when the analysis job completes
- If the CodeQL checks never appear, confirm CodeQL is enabled under Settings → Code security and analysis

## CodeQL Findings Triage

CodeQL runs on every pull request and on pushes to `main`. A new **high** or **critical** finding fails the `Block on critical/high findings` check and blocks merge until it is fixed or explicitly triaged.

### Triaging existing findings into issues

1. Open the repository's **Security → Code scanning alerts** page and filter by severity (`critical`, `high`).
2. For each alert that is not fixed in the same PR, create a tracking issue using the `codeql` and severity labels:

```bash
gh issue create \
  --title "CodeQL: <rule name> in <file>" \
  --label "security,codeql,severity:high" \
  --body "Alert: <link to code scanning alert>
Rule: <rule id>
Severity: <high|critical>
Location: <file>:<line>

## Remediation
<short description of the fix>"
```

3. Use the following severity labels (create them once if missing):

```bash
gh label create "severity:critical" --color "b60205" --description "CodeQL critical finding"
gh label create "severity:high"     --color "d93f0b" --description "CodeQL high finding"
gh label create "severity:medium"   --color "fbca04" --description "CodeQL medium finding"
gh label create "severity:low"      --color "0e8a16" --description "CodeQL low finding"
gh label create "codeql"            --color "5319e7" --description "CodeQL code scanning"
```

4. Dismiss alerts that are false positives or accepted risks directly in the code scanning UI, recording the reason (e.g. "Used in tests") so the dismissal is auditable.
5. Link each issue back to its alert and close the issue once the alert is resolved or dismissed.

### Rule creation fails
- The branch must exist (usually not an issue for main)
- Try creating rules via the GitHub web UI if CLI fails
- Check `gh --version` is at least 2.0.0

### PR touching contracts/ is not blocked
- Confirm `require_code_owner_reviews` is `true` in the branch protection settings
- Confirm `.github/CODEOWNERS` exists on the base branch and lists owners for `contracts/` and `infra/terraform/`
- Note that CODEOWNERS patterns are matched against the base branch, so changes to CODEOWNERS only take effect after they are merged
- Verify the owner listed is a user or team with write access to the repository

## Rollback

To remove branch protection (requires admin access):

```bash
gh api \
  --method DELETE \
  /repos/{owner}/{repo}/branches/main/protection
```

## References

- [GitHub CLI Documentation](https://cli.github.com/manual/)
- [GitHub Branch Protection Rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/managing-a-branch-protection-rule)
- [GitHub API: Branch Protection](https://docs.github.com/en/rest/reference/repos#update-branch-protection)
- [CodeQL Code Scanning](https://docs.github.com/en/code-security/code-scanning/introduction-to-code-scanning/about-code-scanning)
