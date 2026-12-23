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

import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import QuorumProgressBar from "../components/QuorumProgressBar";
import { useProposals } from "../context/ProposalContext";
import { useWallet } from "../context/WalletContext";
import { getDelegation } from "../utils/contract";
import { decodeFullDescriptionCid, fetchFromIpfs } from "../utils/ipfs";
import { sanitizeText } from "../utils/sanitize";

interface ParameterChange {
  key: string;
  currentValue: string;
  proposedValue: string;
}

interface ProposalWithParamChange {
  parameterChange?: Partial<ParameterChange> | null;
  parameter_change?: Partial<ParameterChange> | null;
  description?: string;
}

function normalizeParamChange(raw: Partial<ParameterChange> | null | undefined): ParameterChange | null {
  if (!raw) return null;
  const key = typeof raw.key === "string" ? raw.key.trim() : "";
  const currentValue = raw.currentValue != null ? String(raw.currentValue) : "";
  const proposedValue = raw.proposedValue != null ? String(raw.proposedValue) : "";
  if (!key || (!currentValue && !proposedValue)) return null;
  return { key, currentValue, proposedValue };
}

/**
 * Fallback parser for parameter-change proposals whose payload is not exposed
 * on the proposal object. Expects a line of the form:
 *   Parameter change: <key> from <current> to <proposed>
 * or
 *   Parameter change: <key>: <current> -> <proposed>
 */
function parseParamChangeFromDescription(description: string | undefined): ParameterChange | null {
  if (!description) return null;
  const line = description
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /^parameter\s+change\s*:/i.test(l));
  if (!line) return null;
  const body = line.replace(/^parameter\s+change\s*:/i, "").trim();
  const arrowMatch = body.match(/^(.+?)\s*:\s*(.*?)\s*->\s*(.*)$/);
  if (arrowMatch) {
    const [, key, currentValue, proposedValue] = arrowMatch;
    if (key.trim()) return { key: key.trim(), currentValue: currentValue.trim(), proposedValue: proposedValue.trim() };
  }
  const fromToMatch = body.match(/^(.+?)\s+from\s+(.*?)\s+to\s+(.*)$/i);
  if (fromToMatch) {
    const [, key, currentValue, proposedValue] = fromToMatch;
    if (key.trim()) return { key: key.trim(), currentValue: currentValue.trim(), proposedValue: proposedValue.trim() };
  }
  return null;
}

function getParameterChange(proposal: ProposalWithParamChange | undefined): ParameterChange | null {
  if (!proposal) return null;
  return (
    normalizeParamChange(proposal.parameterChange) ??
    normalizeParamChange(proposal.parameter_change) ??
    parseParamChangeFromDescription(proposal.description)
  );
}

/**
 * Accessible before/after diff for parameter-change proposals (#693).
 * Meaning is conveyed through explicit text labels ("Current", "Proposed",
 * "was"/"becomes") and +/- prefixes, not color alone.
 */
function ParameterChangeDiff({ change }: { change: ParameterChange }) {
  const { t } = useTranslation();
  return (
    <section
      className="parameter-change-diff"
      aria-labelledby="parameter-change-diff-heading"
    >
      <h2 id="parameter-change-diff-heading">{t("proposal.parameterChange.heading", "Parameter change")}</h2>
      <p>
        {t("proposal.parameterChange.configKey", "Config key")}:{" "}
        <code className="parameter-change-key">{sanitizeText(change.key)}</code>
      </p>
      <table className="parameter-change-table">
        <caption>
          {t(
            "proposal.parameterChange.caption",
            "Before and after values for this parameter change proposal",
          )}
        </caption>
        <thead>
          <tr>
            <th scope="col">{t("proposal.parameterChange.label", "Label")}</th>
            <th scope="col">{t("proposal.parameterChange.value", "Value")}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">
              <span aria-hidden="true">− </span>
              {t("proposal.parameterChange.current", "Current")}
            </th>
            <td>
              <span className="visually-hidden">
                {t("proposal.parameterChange.currentPrefix", "Current value:")}{" "}
              </span>
              <del>{sanitizeText(change.currentValue || "—")}</del>
            </td>
          </tr>
          <tr>
            <th scope="row">
              <span aria-hidden="true">+ </span>
              {t("proposal.parameterChange.proposed", "Proposed")}
            </th>
            <td>
              <span className="visually-hidden">
                {t("proposal.parameterChange.proposedPrefix", "Proposed value:")}{" "}
              </span>
              <ins>{sanitizeText(change.proposedValue || "—")}</ins>
            </td>
          </tr>
        </tbody>
      </table>
      <p className="parameter-change-summary">
        {sanitizeText(change.key)}{" "}
        {t("proposal.parameterChange.was", "was")}{" "}
        <strong>{sanitizeText(change.currentValue || "—")}</strong>{" "}
        {t("proposal.parameterChange.becomes", "becomes")}{" "}
        <strong>{sanitizeText(change.proposedValue || "—")}</strong>.
      </p>
    </section>
  );
}

/**
 * Surfaces the connected wallet's delegation state for this proposal (#678).
 * When the wallet has delegated its voting power, direct voting is disabled
 * and the voter is pointed at the delegation controls in VotingPanel.
 */
function DelegationNotice({ proposalId }: { proposalId: string | undefined }) {
  const { t } = useTranslation();
  const { address } = useWallet();
  const [delegatee, setDelegatee] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!address || !proposalId) {
      setDelegatee(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    getDelegation(address, proposalId)
      .then((result) => {
        if (!cancelled) setDelegatee(result ?? null);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load delegation status.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [address, proposalId]);

  if (!address) return null;
  if (loading) {
    return (
      <p role="status" className="delegation-status">
        {t("delegation.checkingStatus", "Checking delegation status…")}
      </p>
    );
  }
  if (error) {
    return (
      <p role="alert" className="error-state">
        {sanitizeText(error)}
      </p>
    );
  }
  if (!delegatee) return null;

  return (
    <div role="status" className="delegation-notice" aria-live="polite">
      <p>
        {t("delegation.delegatedNotice", {
          defaultValue:
            "Your voting power is delegated to {{delegatee}}. Direct voting is unavailable while delegated.",
          delegatee: sanitizeText(delegatee),
        })}
      </p>
      <a href="#voting-panel-delegation">
        {t("delegation.manage", "Manage delegation")}
      </a>
    </div>
  );
}

/**
 * Renders a proposal's description, resolving the full text from IPFS when
 * the on-chain description carries a `fullDescriptionCid` marker (#331).
 * Falls back to the on-chain excerpt if the gateway is unreachable.
 */
function ProposalDescription({ description }: { description: string | undefined }) {
  const decoded = description ? decodeFullDescriptionCid(description) : null;
  const [fullText, setFullText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!decoded) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchFromIpfs(decoded.cid)
      .then((text) => {
        if (!cancelled) setFullText(text);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load full description from IPFS.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // decoded is derived from `description`; re-run only when the CID changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decoded?.cid]);

  if (!description) return null;
  if (!decoded) return <p className="proposal-description">{sanitizeText(description)}</p>;

  return (
    <div className="proposal-description" aria-live="polite">
      <p>{sanitizeText(decoded.excerpt.trim())}</p>
      {loading && <p role="status">Loading full description from IPFS…</p>}
      {!loading && fullText && (
        <p className="proposal-description-full">{sanitizeText(fullText)}</p>
      )}
      {!loading && error && (
        <p role="alert" className="error-state">
          {sanitizeText(error)} (CID: {sanitizeText(decoded.cid)})
        </p>
      )}
    </div>
  );
}

export default function ProposalDetail() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const { proposals } = useProposals();
  const proposal = proposals?.find((p) => String(p.id) === id);
  const parameterChange = getParameterChange(proposal as ProposalWithParamChange | undefined);

  return (
    <>
      <div>{t("proposal.title")}</div>
      <DelegationNotice proposalId={id} />
      <ProposalDescription description={proposal?.description} />
      {parameterChange && <ParameterChangeDiff change={parameterChange} />}
      {proposal && (
        <QuorumProgressBar totalVotes={proposal.totalWeight} quorum={proposal.quorum} />
      )}
      <a href={`/api/proposals/${id}/votes.csv`} download>
        Export Votes as CSV
      </a>
    </>
  );
}

