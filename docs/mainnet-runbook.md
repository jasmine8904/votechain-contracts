# Mainnet Deployment Runbook

> **Audience:** Release engineers and on-call engineers performing or reviewing a mainnet deployment.
> **Related:** [`scripts/deploy_mainnet.sh`](../scripts/deploy_mainnet.sh), [`.github/workflows/deploy-mainnet.yml`](../.github/workflows/deploy-mainnet.yml)

---

## Overview

VoteChain mainnet deployments follow a **build → staging → manual approval → mainnet** pipeline enforced by GitHub Actions and GitHub Environments.

```
Push version tag (v*.*.*)
        │
        ▼
┌──────────────────┐
│  Verify CI green │  Confirms tests passed on the exact commit being deployed
└──────────────────┘
        │
        ▼
┌──────────────────────────┐
│  Download CI WASM binary │  Reuses the artifact from CI — no re-build
└──────────────────────────┘
        │
        ▼
┌────────────────────────────┐
│  Deploy to staging (testnet)│  Real deploy + smoke tests against testnet
└────────────────────────────┘
        │
        ▼
┌─────────────────────────────────┐
│  Manual approval gate (mainnet  │  GitHub Environment: "mainnet" — requires
│  Environment required reviewers)│  N reviewers to approve via GitHub UI
└─────────────────────────────────┘
        │
        ▼
┌─────────────────────────────┐
│  Deploy to mainnet          │  Same WASM binary — no re-build
└─────────────────────────────┘
        │
        ▼
┌──────────────────────────────────┐
│  Update config/mainnet.toml      │  Contract addresses committed back to repo
│  Create GitHub Release           │  Release note with addresses + WASM hashes
└──────────────────────────────────┘
```

---

## Prerequisites

Before cutting a release tag, confirm all of the following:

| Check | Command / Location |
|-------|--------------------|
| All CI checks pass on `main` | GitHub Actions → CI workflow |
| Security audit clean | `cargo audit` in CI |
| WASM size within budget | CI build-wasm job |
| `CHANGELOG.md` updated | `CHANGELOG.md` |
| ADRs updated if architecture changed | `docs/adr/` |
| At least one reviewer available to approve | GitHub → Settings → Environments → mainnet |
| `MAINNET_SECRET_KEY` secret set | GitHub → Settings → Secrets → Actions |
| `MAINNET_ADMIN_ADDRESS` secret set | GitHub → Settings → Secrets → Actions |
| `STAGING_SECRET_KEY` secret set | GitHub → Settings → Secrets → Actions |
| `STAGING_ADMIN_ADDRESS` secret set | GitHub → Settings → Secrets → Actions |

---

## Step-by-Step Deployment

### 1. Create and push a version tag

```bash
# Ensure you are on the latest main
git checkout main
git pull origin main

# Tag follows semver: v<major>.<minor>.<patch>
git tag -a v1.2.3 -m "Release v1.2.3"
git push origin v1.2.3
```

This triggers the `deploy-mainnet.yml` workflow automatically.

### 2. Monitor the CI verification step

Open **GitHub Actions → Deploy to Mainnet** and watch the **Verify CI Green** job.

- The job polls for up to 10 minutes waiting for any in-progress CI runs on the same commit to finish.
- If CI has not passed it aborts with `❌ CI did not pass`.
- If CI passed it continues to the next job.

### 3. WASM artifact download

The **Download CI WASM Artifact** job locates the `wasm-contracts-*` artifact produced by the
CI `build-wasm` job for the exact commit being released.

> **Important:** No re-build occurs. The mainnet binary is byte-for-byte identical to what CI tested.

If the artifact cannot be found (e.g., the CI run expired after 90 days), the job fails with
`❌ No wasm-contracts artifact found`. In that case re-run CI on the tag's commit and retry.

### 4. Review the staging deploy

The **Deploy to Staging** job deploys to Stellar testnet using the `staging` GitHub Environment.

- Outputs: token contract ID and governance contract ID on testnet.
- Smoke tests call `total_supply` on the token contract to verify it is live.

Check the step logs before approving the mainnet gate.

### 5. Approve the mainnet gate

After staging passes, the workflow pauses at the **Await Mainnet Approval** job.

A notification appears in:
- GitHub Actions timeline (yellow dot on the `Await Mainnet Approval` job)
- Email/Slack if GitHub notification routing is configured for the `mainnet` Environment

**To approve:**
1. Go to **GitHub Actions → Deploy to Mainnet → the paused run**.
2. Click **Review deployments**.
3. Select the `mainnet` environment and click **Approve and deploy**.

> At least the number of required reviewers configured for the `mainnet` Environment must approve.
> The account that pushed the tag cannot self-approve (configured on the Environment).

### 6. Verify the mainnet deploy

After approval the **Deploy to Mainnet** job runs. Check the logs for:

```
✅ Token deployed: C...
✅ Governance deployed: C...
```

The contract IDs are also captured as job outputs and used in the release notes.

### 7. Confirm config/mainnet.toml commit

A bot commit appears on `main` updating `config/mainnet.toml` with the new contract addresses.
Verify the commit message:

```
chore: update mainnet contract addresses for v1.2.3 [skip ci]
```

### 8. Verify the GitHub Release

Navigate to **GitHub → Releases → v1.2.3** and confirm:

- Token and governance contract addresses are correct.
- WASM SHA-256 hashes are listed.
- Both WASM files are attached as release assets.

---

## Environment Configuration

### Required GitHub Environments

| Environment | Used by | Required reviewers |
|-------------|---------|-------------------|
| `staging` | `deploy-staging` job | None (automated) |
| `mainnet` | `await-approval` and `deploy-mainnet` jobs | **Set to ≥ 1 (recommend 2)** |

**Setting up the `mainnet` Environment:**
1. GitHub → Settings → Environments → New environment → `mainnet`
2. Enable **Required reviewers** and add the release engineers.
3. Enable **Prevent self-review**.
4. Optionally set **Deployment branch rules** to tags matching `v*.*.*` only.

### Required Secrets

| Secret | Environment | Description |
|--------|-------------|-------------|
| `MAINNET_SECRET_KEY` | `mainnet` | Stellar secret key for the deployer account |
| `MAINNET_ADMIN_ADDRESS` | `mainnet` | Stellar address that will be the contract admin |
| `STAGING_SECRET_KEY` | `staging` | Stellar secret key for staging deployer |
| `STAGING_ADMIN_ADDRESS` | `staging` | Stellar address for staging admin |

Set secrets at: **GitHub → Settings → Environments → \<env\> → Environment secrets**.

> **Security:** Never commit secret keys to the repository. Rotate keys immediately if exposed.

---

## Manual Deployment (Break-Glass)

If the GitHub Actions pipeline is unavailable, use `scripts/deploy_mainnet.sh` directly
after following all the pre-flight checks above.

```bash
# Dry-run first
STELLAR_SECRET_KEY=$KEY \
STELLAR_ADMIN_ADDRESS=$ADMIN \
./scripts/deploy_mainnet.sh --mainnet --dry-run

# Real deploy (requires interactive confirmation)
STELLAR_SECRET_KEY=$KEY \
STELLAR_ADMIN_ADDRESS=$ADMIN \
./scripts/deploy_mainnet.sh --mainnet
```

After a manual deploy, manually update `config/mainnet.toml` and create a GitHub Release.

---

## Admin Key Rotation

Rotating the governance contract admin is a separate operational procedure
covered in its own runbook:

> **[docs/admin-key-rotation-runbook.md](admin-key-rotation-runbook.md)**

That runbook covers: when to rotate, prerequisites, the two-step
propose/accept flow via `scripts/rotate-admin.sh`, on-chain verification,
and rollback procedures for each failure mode.

---

## Logging and Log Rotation

Production containers (`backend`, `indexer`) log structured JSON to stdout. Local `json-file`
rotation (`docker-compose.yml`, 100MB × 5 files per service) bounds host disk usage, but mainnet
deployments must also ship logs to a centralised backend (Loki or CloudWatch Logs) with **30-day
retention**.

> **See the consolidated observability guide:** [docs/observability.md](observability.md) — it is
> the single source of truth for log driver configuration, retention, metrics, dashboards, and
> alert routing. The notes below are a quick reference only.

---

## Incident Response

Use this section when a mainnet deployment or a running mainnet service misbehaves. Work through
**Detect → Mitigate → Rollback** in order; do not skip straight to rollback before the incident
is understood and the status has been communicated.

### 1. Detect

Confirm the incident from at least one independent signal before paging:

| Source | What to check |
|--------|---------------|
| **Prometheus alerts** | Rules live in [`infra/prometheus/alerts.yml`](../infra/prometheus/alerts.yml). Check the Alertmanager UI or `curl -s localhost:9093/api/v2/alerts`. |
| **Health probes** | `GET /live` (process liveness) and `GET /ready` (dependency readiness — DB, RPC). A failing `/ready` with a passing `/live` means a dependency is down, not the process. |
| **Grafana dashboards** | [VoteChain Backend dashboard](http://localhost:3002/d/votechain-backend) — error rate, request latency, indexer lag. |
| **Logs** | Structured JSON on stdout; query the centralised backend (Loki / CloudWatch Logs) for `level=error` and the affected service name. |
| **On-chain state** | [Stellar Expert](https://stellar.expert) — contract events, transaction failures, admin calls. |

Record the first detection time, the alert name, and the affected contract IDs / service names in
the incident channel.

### 2. Mitigate

Stop the bleeding before fixing the root cause:

1. **Pause the governance contract** (blocks all state-changing operations while leaving reads
   intact):
   ```bash
   stellar contract invoke \
     --id "$GOVERNANCE_CONTRACT_ID" \
     --source "$ADMIN_SECRET_KEY" \
     --network mainnet \
     -- pause --admin "$ADMIN_ADDRESS"
   ```
   Verify with a read call (`is_paused` / `get_config`) and note the ledger number in the
   incident channel. Unpausing is the same call with `unpause`.
2. **Disable affected services** — scale down or stop the unhealthy component so it cannot write
   bad state:
   ```bash
   docker compose stop backend indexer   # or: systemctl stop votechain-indexer
   ```
3. **Communicate status** — post an initial update in the incident channel within 15 minutes of
   detection: what is affected, what has been paused/stopped, and the next update time. Update
   the public status page if user-facing behaviour is degraded.
4. **Preserve evidence** — capture logs and metrics snapshots before restarting anything.

### 3. Rollback

If mitigation is not sufficient, follow the [Rollback](#rollback) procedure below. Rollback is
only appropriate when a **newly deployed** version is the cause; for admin-key compromise use
[docs/admin-key-rotation-runbook.md](admin-key-rotation-runbook.md) instead.

---

## On-call Contacts and Escalation

| Role | Who | Contact | Escalation timeout |
|------|-----|---------|--------------------|
| **Primary on-call** | Rotating engineer (see PagerDuty schedule) | PagerDuty → `votechain-mainnet` service | Acknowledge within **5 min** |
| **Secondary on-call** | Rotating engineer (backup) | PagerDuty auto-escalation | Escalated automatically after **5 min** unacknowledged |
| **Release engineer** | Owner of the current release | `#votechain-releases` Slack channel | Escalate after **15 min** without mitigation |
| **Security lead** | Security team lead | PagerDuty → `votechain-security` service | Escalate immediately on suspected key compromise or unauthorised admin call |

**Paging channel:** PagerDuty service `votechain-mainnet` (primary/secondary) and
`votechain-security` (security). All incident discussion happens in the `#votechain-incidents`
Slack channel; the PagerDuty incident is the system of record for timeline and postmortem.

**Escalation rules:**

- No acknowledgement within 5 minutes → PagerDuty escalates to the secondary on-call.
- No mitigation within 15 minutes → page the release engineer.
- Any suspected key compromise, unauthorised admin call, or contract drain → page the security
  lead **immediately**, in parallel with the primary on-call.
- After resolution, open a postmortem within 48 hours and link it from the incident record.

---

## Rollback

There is no on-chain contract rollback. Once deployed, a contract is immutable. Rollback means
**re-pointing the deployment at the last known-good release** using the tested rollback script
introduced in #597.

### Tested rollback script

The rollback path is [`scripts/rollback_mainnet.sh`](../scripts/rollback_mainnet.sh). It is
exercised in CI against staging on every release, so it is the only supported rollback
mechanism — do not hand-edit contract addresses during an incident.

**Preconditions:**

- The previous release's contract addresses and WASM hashes are recorded in the GitHub Release
  for that version (see [Step 8](#8-verify-the-github-release)).
- `MAINNET_SECRET_KEY` and `MAINNET_ADMIN_ADDRESS` are available in your shell (never commit
  them).
- The governance contract is paused (see [Mitigate](#2-mitigate)) so no writes land mid-rollback.
- You have confirmed with the release engineer that rollback — not forward-fix — is the chosen
  path.

**Required environment variables:**

| Variable | Description |
|----------|-------------|
| `STELLAR_SECRET_KEY` | Deployer/admin secret key for mainnet |
| `STELLAR_ADMIN_ADDRESS` | Admin address for the governance contract |
| `ROLLBACK_TARGET_VERSION` | Version tag to roll back to (e.g. `v1.2.2`) |

**Invocation:**

```bash
# 1. Dry-run first — prints the target addresses and the config diff, changes nothing
STELLAR_SECRET_KEY=$KEY \
STELLAR_ADMIN_ADDRESS=$ADMIN \
ROLLBACK_TARGET_VERSION=v1.2.2 \
./scripts/rollback_mainnet.sh --mainnet --dry-run

# 2. Real rollback (requires interactive confirmation)
STELLAR_SECRET_KEY=$KEY \
STELLAR_ADMIN_ADDRESS=$ADMIN \
ROLLBACK_TARGET_VERSION=v1.2.2 \
./scripts/rollback_mainnet.sh --mainnet
```

The script:

1. Resolves the target release's contract addresses from the GitHub Release metadata.
2. Rewrites `config/mainnet.toml` and `.env.mainnet` to point at the target addresses.
3. Restarts `backend` and `indexer` so they pick up the new configuration.
4. Verifies the contracts are reachable via `total_supply` / `get_config` reads.

**Post-rollback verification:**

- [ ] `config/mainnet.toml` contains the target version's token and governance contract IDs
      (`git diff config/mainnet.toml` shows only the expected address changes).
- [ ] `.env.mainnet` contains the matching `TOKEN_CONTRACT_ID` / `GOVERNANCE_CONTRACT_ID`.
- [ ] `GET /ready` returns 200 and the indexer lag metric is below 60s.
- [ ] Unpause the governance contract if the rollback target should accept writes.
- [ ] Commit the config change with `chore: rollback mainnet to vX.Y.Z [skip ci]` and post the
      outcome in the incident channel.

**Other mitigation options** (when rollback is not appropriate):

1. **Pause the contract** — Call `pause(admin)` to block all state-changing operations.
2. **Deploy a new version** — Push a new version tag to trigger a new deployment via
   [`scripts/deploy_mainnet.sh`](../scripts/deploy_mainnet.sh) / the
   [deploy-mainnet workflow](../.github/workflows/deploy-mainnet.yml).
3. **Rotate the admin key** — If the admin key is suspected compromised, follow
   [docs/admin-key-rotation-runbook.md](admin-key-rotation-runbook.md).

---

## Troubleshooting

### `❌ No wasm-contracts artifact found`

The CI artifact for this commit has expired (90-day retention) or CI has not run.
- Re-run the CI workflow on the tag commit.
- Re-push the tag after CI completes: `git push origin v1.2.3 --force` (only if tag is wrong).

### `❌ CI did not pass`

Fix the failing CI check, push a new tag (e.g., `v1.2.4`), and restart the process.

### Stellar CLI errors during deploy

- Ensure `MAINNET_SECRET_KEY` is a funded mainnet account.
- Check RPC URL is reachable: `curl https://horizon.stellar.org`.
- Verify the deployer account has sufficient XLM for transaction fees.

### Approval gate not appearing

- Confirm the `mainnet` GitHub Environment exists and has required reviewers.
- Check the Actions run is not stuck on a prior step.

---

## Checklist — Post-Deploy

- [ ] Contract addresses in `config/mainnet.toml` are correct
- [ ] GitHub Release `v*.*.* ` created with addresses and WASM hashes
- [ ] CHANGELOG.md entry merged to `main`
- [ ] Announce in community channels
- [ ] Monitor contract events on [Stellar Expert](https://stellar.expert) for the first 24 hours

---

## Indexer Lag

> **Alert:** `IndexerLagHigh` — fires when `indexer_event_lag_seconds > 300` for 2 minutes.

The indexer consumes Soroban events emitted by the governance contract and writes them to
PostgreSQL. When it falls behind, the UI shows stale proposal states (e.g., proposals that
have finalised on-chain still appear as Active in the dashboard).

### What triggers the alert

The Prometheus metric `indexer_event_lag_seconds` measures the wall-clock delta between
the timestamp of the most recently finalised on-chain event and the timestamp when the
indexer last persisted it. When this exceeds **300 seconds (5 minutes)**, the
`IndexerLagHigh` alert fires at `critical` severity.

### Immediate response

1. **Check the indexer process:**
   ```bash
   # In the deployment environment
   systemctl status votechain-indexer   # or: docker compose logs indexer
   ```
2. **Look for errors in the logs** — common causes:
   - Lost connection to the Stellar RPC node (network partition, node restart)
   - PostgreSQL connection pool exhausted
   - Indexer OOM-killed or crashed with a panic

3. **Restart the indexer** (safe — it picks up from its last checkpoint):
   ```bash
   systemctl restart votechain-indexer   # or: docker compose restart indexer
   ```

4. **Verify recovery** — the metric should drop below 60s within 2–3 minutes of
   a successful restart. If it does not, escalate.

### If the indexer is healthy but lag persists

- **Check Stellar RPC node health:** `curl https://soroban-mainnet.stellar.org/` and compare
  `ledger_current` against [Stellar Expert](https://stellar.expert) to detect node lag.
- **Check database disk / connection limits** — a full disk or max connections error
  can cause silent write failures without crashing the process.

### Grafana dashboard

The **Indexer event lag (seconds)** panel on the
[VoteChain Backend dashboard](http://localhost:3002/d/votechain-backend) shows a
time-series of the lag metric with threshold lines at 120s (warning) and 300s (critical).
