// Copyright 2024 VoteChain Contributors
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TransactionToast } from "../components/TransactionToast";
import { VoteConfirmationDialog, VoteChoice } from "../components/VoteConfirmationDialog";
import { useTransactionStatus } from "../hooks/useTransactionStatus";
import { useWallet } from "../context/WalletContext";
import { sanitizeText } from "../utils/sanitize";
import type { RawProposal } from "../types";
import { VoteChainClient, FreighterSigner, Networks, type Vote } from "@votechain/sdk";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface VotedSet {
  [proposalId: number]: VoteChoice;
}

// ---------------------------------------------------------------------------
// Freighter signing helper using SDK
// ---------------------------------------------------------------------------

function getFreighter(): import("@votechain/sdk").FreighterApi | undefined {
  return (window as unknown as Record<string, unknown>).freighter as
    | import("@votechain/sdk").FreighterApi
    | undefined;
}

/**
 * Cast a vote using the VoteChain SDK with Freighter.
 * Builds a real contract invocation transaction, signs it with Freighter,
 * and submits it to the Stellar network.
 */
async function castVoteViaFreighter(
  proposalId: number,
  choice: VoteChoice,
  network: string
): Promise<string> {
  const freighter = getFreighter();
  if (!freighter) throw new Error("Freighter extension not found.");

  // Get contract configuration from environment
  const rpcUrl = import.meta.env.VITE_SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
  const contractId = import.meta.env.VITE_GOVERNANCE_CONTRACT_ID;
  if (!contractId) throw new Error("Governance contract ID not configured (VITE_GOVERNANCE_CONTRACT_ID).");

  // Determine network passphrase
  const networkPassphrase = network === "testnet" ? Networks.TESTNET : Networks.PUBLIC;

  // Create SDK client and signer
  const client = new VoteChainClient({
    rpcUrl,
    networkPassphrase,
    contractId,
  });
  const signer = new FreighterSigner(freighter);

  // Map UI choice to SDK vote type
  const vote: Vote = choice as Vote;

  // Get voter address
  const voter = await signer.publicKey();

  // Cast vote
  const result = await client.castVote(signer, {
    voter,
    proposalId: BigInt(proposalId),
    vote,
  });

  return result.hash;
}

/**
 * Delegate voting power to another address using the VoteChain SDK with Freighter.
 * Invokes the governance contract's `set_delegation` method.
 */
async function setDelegationViaFreighter(
  delegatee: string,
  network: string
): Promise<string> {
  const freighter = getFreighter();
  if (!freighter) throw new Error("Freighter extension not found.");

  const rpcUrl = import.meta.env.VITE_SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
  const contractId = import.meta.env.VITE_GOVERNANCE_CONTRACT_ID;
  if (!contractId) throw new Error("Governance contract ID not configured (VITE_GOVERNANCE_CONTRACT_ID).");

  const networkPassphrase = network === "testnet" ? Networks.TESTNET : Networks.PUBLIC;

  const client = new VoteChainClient({
    rpcUrl,
    networkPassphrase,
    contractId,
  });
  const signer = new FreighterSigner(freighter);

  const delegator = await signer.publicKey();

  const result = await client.setDelegation(signer, {
    delegator,
    delegatee,
  });

  return result.hash;
}

/**
 * Revoke an existing delegation using the VoteChain SDK with Freighter.
 * Invokes the governance contract's `undelegate` method.
 */
async function undelegateViaFreighter(network: string): Promise<string> {
  const freighter = getFreighter();
  if (!freighter) throw new Error("Freighter extension not found.");

  const rpcUrl = import.meta.env.VITE_SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
  const contractId = import.meta.env.VITE_GOVERNANCE_CONTRACT_ID;
  if (!contractId) throw new Error("Governance contract ID not configured (VITE_GOVERNANCE_CONTRACT_ID).");

  const networkPassphrase = network === "testnet" ? Networks.TESTNET : Networks.PUBLIC;

  const client = new VoteChainClient({
    rpcUrl,
    networkPassphrase,
    contractId,
  });
  const signer = new FreighterSigner(freighter);

  const delegator = await signer.publicKey();

  const result = await client.undelegate(signer, { delegator });

  return result.hash;
}

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

function secondsUntil(endTime: number): number {
  return Math.max(0, endTime - Math.floor(Date.now() / 1000));
}

function formatDuration(secs: number): string {
  // #330: countdown resolution scales with how much time is left so the
  // display stays readable — days/hours/minutes/seconds when there is more
  // than a day left, minutes/seconds once under an hour, and an explicit
  // "Voting closed" state once end_time has passed.
  if (secs <= 0) return "Voting closed";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (secs > 86400) return `${d}d ${h}h ${m}m ${s}s remaining`;
  if (secs >= 3600) return `${h}h ${m}m remaining`;
  return `${m}m ${s}s remaining`;
}

/**
 * Coarse bucket used to throttle screen-reader announcements: the countdown
 * is announced only when it crosses a minute boundary or a key threshold
 * (1 day / 1 hour / 1 minute / expiry), never every second.
 */
function announcementBucket(secs: number): string {
  if (secs <= 0) return "closed";
  if (secs <= 60) return "minute";
  if (secs <= 3600) return `hour:${Math.floor(secs / 60)}`;
  if (secs <= 86400) return `day:${Math.floor(secs / 3600)}`;
  return `multi:${Math.floor(secs / 86400)}`;
}

function formatAnnouncement(secs: number): string {
  if (secs <= 0) return "Voting closed";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (secs > 86400) return `${d} day${d === 1 ? "" : "s"} remaining`;
  if (secs >= 3600) return `${h} hour${h === 1 ? "" : "s"} remaining`;
  if (secs >= 60) return `${m} minute${m === 1 ? "" : "s"} remaining`;
  return "Less than a minute remaining";
}

function fmt(n: number): string {
  return n.toLocaleString();
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function QuorumBar({ total, quorum }: { total: number; quorum: number }) {
  const pct = quorum > 0 ? Math.min(100, (total / quorum) * 100) : 0;
  const met = total >= quorum;
  return (
    <div className="quorum-wrap" aria-label={`Quorum ${pct.toFixed(0)}% of ${fmt(quorum)} required${met ? ", met" : ", not yet met"}`}>
      <div
        className="quorum-bar-track"
        role="progressbar"
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={`quorum-bar-fill${met ? " quorum-bar-fill--met" : ""}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="quorum-label">
        Quorum {pct.toFixed(0)}%{met ? " ✓" : ""}
      </span>
    </div>
  );
}

interface VoteTalliesProps {
  yes: number;
  no: number;
  abstain: number;
}

function VoteTallies({ yes, no, abstain }: VoteTalliesProps) {
  const total = yes + no + abstain;
  const yesP = total > 0 ? ((yes / total) * 100).toFixed(1) : "0.0";
  const noP = total > 0 ? ((no / total) * 100).toFixed(1) : "0.0";
  const absP = total > 0 ? ((abstain / total) * 100).toFixed(1) : "0.0";

  return (
    <div className="vote-summary" aria-label="Vote summary">
      <div
        className="vote-bar-wrap"
        role="img"
        aria-label={`Yes ${yesP}%, No ${noP}%, Abstain ${absP}%`}
      >
        <div className="vote-bar-yes" style={{ width: `${yesP}%` }} />
        <div className="vote-bar-no" style={{ width: `${noP}%` }} />
        <div className="vote-bar-abstain" style={{ width: `${absP}%` }} />
      </div>
      <div className="vote-counts">
        <span className="vote-count-item">
          <span className="vote-dot dot-yes" aria-hidden="true" />
          Yes <strong>{fmt(yes)}</strong>
        </span>
        <span className="vote-count-item">
          <span className="vote-dot dot-no" aria-hidden="true" />
          No <strong>{fmt(no)}</strong>
        </span>
        <span className="vote-count-item">
          <span className="vote-dot dot-abstain" aria-hidden="true" />
          Abstain <strong>{fmt(abstain)}</strong>
        </span>
      </div>
    </div>
  );
}

interface ProposalCardProps {
  proposal: RawProposal;
  voted: VoteChoice | undefined;
  selectedChoice: VoteChoice | undefined;
  onVote: (choice: VoteChoice) => void;
  submitting: boolean;
  delegatedTo: string | null;
}

function ProposalCard({
  proposal,
  voted,
  selectedChoice,
  onVote,
  submitting,
  delegatedTo,
}: ProposalCardProps) {
  // Always derive remaining time from the proposal's on-chain end_time so the
  // countdown stays accurate across reloads and never drifts from a local
  // start timestamp.
  const secs = secondsUntil(proposal.end_time);
  const expired = secs <= 0;
  const endingSoon = !expired && secs < 3600;
  const isDelegated = delegatedTo !== null;

  // Throttled screen-reader announcement: only changes at minute boundaries
  // and key thresholds (1 day / 1 hour / 1 minute / expiry).
  const bucket = announcementBucket(secs);
  const [announcement, setAnnouncement] = useState(() => formatAnnouncement(secs));
  const lastBucketRef = useRef(bucket);

  useEffect(() => {
    if (lastBucketRef.current === bucket) return;
    lastBucketRef.current = bucket;
    setAnnouncement(formatAnnouncement(secs));
  }, [bucket, secs]);

  return (
    <article
      className={`proposal-card${expired ? " proposal-card--closed" : ""}`}
      aria-label={`Proposal ${proposal.id}: ${sanitizeText(proposal.title)}`}
    >
      <header className="card-header">
        <div className="card-title-row">
          <span className="proposal-id" aria-label="Proposal ID">
            #{proposal.id}
          </span>
          <h3 className="proposal-title">{sanitizeText(proposal.title)}</h3>
        </div>
        <span
          className={`state-badge ${expired ? "badge-closed" : "badge-active"}`}
          role="status"
          aria-label={expired ? "Status: Voting closed" : "Status: Active"}
        >
          {expired ? "Voting closed" : "Active"}
        </span>
      </header>

      <VoteTallies
        yes={proposal.votes_yes}
        no={proposal.votes_no}
        abstain={proposal.votes_abstain}
      />

      <QuorumBar
        total={proposal.votes_yes + proposal.votes_no + proposal.votes_abstain}
        quorum={proposal.quorum}
      />

      <div className="card-footer">
        <span
          className={`countdown${endingSoon ? " ending-soon" : ""}${expired ? " countdown--closed" : ""}`}
          role="timer"
          aria-label={
            expired
              ? "Voting closed for this proposal"
              : `Time remaining: ${formatDuration(secs)}`
          }
        >
          <svg
            aria-hidden="true"
            focusable="false"
            width="14"
            height="14"
            viewBox="0 0 14 14"
            fill="none"
          >
            <circle cx="7" cy="7" r="6" stroke="currentColor" strokeWidth="1.4" />
            <path
              d="M7 4v3l2 1.5"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
          {formatDuration(secs)}
        </span>
        {/* Throttled live region: announces only at minute/threshold changes. */}
        <span className="sr-only" aria-live="polite" aria-atomic="true">
          {announcement}
        </span>
      </div>

      {expired ? (
        <p className="voting-closed" role="status">
          Voting closed — this proposal is no longer accepting votes.
        </p>
      ) : voted ? (
        <p className="already-voted" aria-live="polite">
          You voted <strong>{voted}</strong> on this proposal.
        </p>
      ) : isDelegated ? (
        <p className="delegated-blocked" role="status" aria-live="polite">
          You have delegated your voting power to{" "}
          <strong>
            {delegatedTo!.slice(0, 6)}…{delegatedTo!.slice(-4)}
          </strong>
          . Undelegate to vote directly on this proposal.
        </p>
      ) : (
        <div
          className="vote-actions"
          role="group"
          aria-label={`Vote on proposal ${proposal.id}`}
        >
          {(["Yes", "No", "Abstain"] as VoteChoice[]).map((choice) => (
            <button
              key={choice}
              type="button"
              className={`vote-btn vote-btn--${choice.toLowerCase()}`}
              onClick={() => onVote(choice)}
              disabled={submitting || expired}
              aria-label={`Vote ${choice} on proposal ${proposal.id}: ${sanitizeText(proposal.title)}`}
              aria-pressed={selectedChoice === choice}
            >
              {choice}
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export default function VotingPanel() {
  const { t } = useTranslation();
  const { connected, connecting, connect, address, network } = useWallet();
  const { tx, submit, retry, reset } = useTransactionStatus();

  const [proposals, setProposals] = useState<RawProposal[]>([]);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Track which proposals the user has already voted on this session.
  const [voted, setVoted] = useState<VotedSet>({});

  // Confirmation dialog state
  const [pendingProposal, setPendingProposal] = useState<RawProposal | null>(null);
  const [pendingChoice, setPendingChoice] = useState<VoteChoice | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Delegation state: the address this voter has delegated to, if any.
  const [delegatedTo, setDelegatedTo] = useState<string | null>(null);
  const [delegateInput, setDelegateInput] = useState("");
  const [delegating, setDelegating] = useState(false);
  const [delegationError, setDelegationError] = useState<string | null>(null);

  // Countdown tick ref
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [, forceUpdate] = useState(0);

  // ── Fetch active proposals ────────────────────────────────────────────────

  const fetchProposals = useCallback(async () => {
    setLoading(true);
    setFetchError(null);
    try {
      const res = await fetch("/api/proposals", {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      const data = await res.json();
      const all: RawProposal[] = Array.isArray(data)
        ? data
        : (data.proposals ?? []);
      setProposals(all.filter((p) => p.state === "Active"));
    } catch (err: unknown) {
      setFetchError(
        (err as { message?: string })?.message ?? "Failed to load proposals."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (connected) fetchProposals();
  }, [connected, fetchProposals]);

  // ── Countdown ticks ───────────────────────────────────────────────────────

  useEffect(() => {
    if (proposals.length === 0) return;
    tickRef.current = setInterval(() => forceUpdate((n) => n + 1), 1000);
    return () => {
      if (tickRef.current) {
        clearInterval(tickRef.current);
        tickRef.current = null;
      }
    };
  }, [proposals]);

  // ── Vote flow ─────────────────────────────────────────────────────────────

  function openConfirmation(proposal: RawProposal, choice: VoteChoice) {
    if (delegatedTo) {
      // Delegated voters cannot vote directly; the UI already blocks this,
      // but guard here as well so no vote transaction can be submitted.
      return;
    }
    setPendingProposal(proposal);
    setPendingChoice(choice);
  }

  async function confirmVote() {
    if (!pendingProposal || !pendingChoice || !network) return;
    if (delegatedTo) {
      setPendingProposal(null);
      setPendingChoice(null);
      return;
    }
    setSubmitting(true);
    setPendingProposal(null);
    setPendingChoice(null);
    try {
      const hash = await castVoteViaFreighter(
        pendingProposal.id,
        pendingChoice,
        network
      );
      setVoted((prev) => ({ ...prev, [pendingProposal.id]: pendingChoice }));
      submit(hash);
    } catch (err: unknown) {
      // Surface signing errors through the transaction toast
      submit("error");
      console.error("[VotingPanel] castVote error:", err);
    } finally {
      setSubmitting(false);
    }
  }

  // ── Delegation flow ───────────────────────────────────────────────────────

  async function handleDelegate() {
    const delegatee = delegateInput.trim();
    if (!delegatee || !network) return;
    setDelegationError(null);
    setDelegating(true);
    try {
      const hash = await setDelegationViaFreighter(delegatee, network);
      setDelegatedTo(delegatee);
      setDelegateInput("");
      submit(hash);
    } catch (err: unknown) {
      setDelegationError(
        (err as { message?: string })?.message ?? "Failed to delegate voting power."
      );
      submit("error");
      console.error("[VotingPanel] setDelegation error:", err);
    } finally {
      setDelegating(false);
    }
  }

  async function handleUndelegate() {
    if (!network) return;
    setDelegationError(null);
    setDelegating(true);
    try {
      const hash = await undelegateViaFreighter(network);
      setDelegatedTo(null);
      submit(hash);
    } catch (err: unknown) {
      setDelegationError(
        (err as { message?: string })?.message ?? "Failed to undelegate voting power."
      );
      submit("error");
      console.error("[VotingPanel] undelegate error:", err);
    } finally {
      setDelegating(false);
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <section aria-labelledby="voting-panel-title">
      <h2 id="voting-panel-title">Voting Panel</h2>

      <TransactionToast
        tx={tx}
        onRetry={tx.hash ? () => retry(tx.hash!) : undefined}
        onDismiss={reset}
      />

      {/* Wallet not connected */}
      {!connected && (
        <div className="wallet-prompt" role="status">
          <p>Connect your Freighter wallet to browse and vote on active proposals.</p>
          <button
            type="button"
            onClick={connect}
            disabled={connecting}
            aria-label="Connect Freighter wallet"
            className="btn-primary"
          >
            {connecting ? "Connecting…" : "Connect Wallet"}
          </button>
        </div>
      )}

      {/* Loading */}
      {connected && loading && (
        <p aria-busy="true" aria-live="polite">
          {t("app.loading")}
        </p>
      )}

      {/* Fetch error */}
      {connected && !loading && fetchError && (
        <div role="alert" className="error-state">
          <p>{fetchError}</p>
          <button type="button" onClick={fetchProposals} className="filter-btn">
            Retry
          </button>
        </div>
      )}

      {/* Delegation panel */}
      {connected && (
        <div className="delegation-panel" aria-label="Vote delegation">
          <h3>Vote Delegation</h3>
          {delegatedTo ? (
            <div className="delegation-status" role="status" aria-live="polite">
              <p>
                Delegated: your voting power is delegated to{" "}
                <strong>
                  {delegatedTo.slice(0, 6)}…{delegatedTo.slice(-4)}
                </strong>
                . You cannot vote directly until you undelegate.
              </p>
              <button
                type="button"
                className="btn-secondary"
                onClick={handleUndelegate}
                disabled={delegating}
                aria-label="Undelegate voting power"
              >
                {delegating ? "Undelegating…" : "Undelegate"}
              </button>
            </div>
          ) : (
            <div className="delegation-form">
              <label htmlFor="delegate-address">Delegate to address</label>
              <input
                id="delegate-address"
                type="text"
                value={delegateInput}
                onChange={(e) => setDelegateInput(e.target.value)}
                placeholder="G…"
                disabled={delegating}
                aria-label="Delegatee address"
              />
              <button
                type="button"
                className="btn-primary"
                onClick={handleDelegate}
                disabled={delegating || delegateInput.trim().length === 0}
                aria-label="Delegate voting power"
              >
                {delegating ? "Delegating…" : "Delegate"}
              </button>
            </div>
          )}
          {delegationError && (
            <p role="alert" className="delegation-error">
              {delegationError}
            </p>
          )}
        </div>
      )}

      {/* No active proposals */}
      {connected && !loading && !fetchError && proposals.length === 0 && (
        <p role="status">No active proposals found.</p>
      )}

      {/* Proposal list */}
      {connected && !loading && proposals.length > 0 && (
        <ul className="proposal-list" role="list" aria-label="Active proposals">
          {proposals.map((p) => {
            const expired = secondsUntil(p.end_time) <= 0;
            return (
              <li key={p.id}>
                <ProposalCard
                  proposal={p}
                  voted={voted[p.id]}
                  selectedChoice={pendingProposal?.id === p.id ? pendingChoice : undefined}
                  onVote={(choice) => {
                    if (expired) return;
                    openConfirmation(p, choice);
                  }}
                  submitting={submitting}
                  delegatedTo={delegatedTo}
                />
              </li>
            );
          })}
        </ul>
      )}

      {/* Vote confirmation dialog */}
      {pendingProposal && pendingChoice && (
        <VoteConfirmationDialog
          proposalTitle={sanitizeText(pendingProposal.title)}
          choice={pendingChoice}
          estimatedFee="0.00001 XLM"
          onConfirm={confirmVote}
          onCancel={() => {
            setPendingProposal(null);
            setPendingChoice(null);
          }}
        />
      )}

      {/* Connected wallet info */}
      {connected && address && (
        <p className="wallet-info" aria-label="Connected wallet address">
          Connected: {address.slice(0, 6)}…{address.slice(-4)}
        </p>
      )}
    </section>
  );
}
