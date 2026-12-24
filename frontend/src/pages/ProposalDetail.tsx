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

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import QuorumProgressBar from "../components/QuorumProgressBar";
import { useProposals } from "../context/ProposalContext";
import { useWallet } from "../context/WalletContext";
import { getDelegation } from "../utils/contract";
import { decodeFullDescriptionCid, fetchFromIpfs } from "../utils/ipfs";
import { sanitizeText } from "../utils/sanitize";

interface ProposalComment {
  id: string;
  proposalId: string;
  parentId: string | null;
  author: string;
  body: string;
  cid: string;
  createdAt: string;
  hidden?: boolean;
  flagged?: boolean;
}

interface CommentNode extends ProposalComment {
  children: CommentNode[];
}

/** Builds a nested tree from a flat list of comments, preserving order. */
function buildCommentTree(comments: ProposalComment[]): CommentNode[] {
  const nodes = new Map<string, CommentNode>();
  comments.forEach((c) => nodes.set(c.id, { ...c, children: [] }));
  const roots: CommentNode[] = [];
  nodes.forEach((node) => {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  });
  return roots;
}

async function fetchComments(proposalId: string): Promise<ProposalComment[]> {
  const res = await fetch(`/api/proposals/${encodeURIComponent(proposalId)}/comments`);
  if (!res.ok) throw new Error(`Failed to load comments (${res.status})`);
  const data = (await res.json()) as unknown;
  return Array.isArray(data) ? (data as ProposalComment[]) : [];
}

async function postComment(
  proposalId: string,
  body: string,
  parentId: string | null,
): Promise<ProposalComment> {
  const res = await fetch(`/api/proposals/${encodeURIComponent(proposalId)}/comments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body, parentId }),
  });
  if (!res.ok) throw new Error(`Failed to post comment (${res.status})`);
  return (await res.json()) as ProposalComment;
}

async function moderateComment(
  proposalId: string,
  commentId: string,
  action: "hide" | "flag",
): Promise<void> {
  const res = await fetch(
    `/api/proposals/${encodeURIComponent(proposalId)}/comments/${encodeURIComponent(commentId)}/${action}`,
    { method: "POST" },
  );
  if (!res.ok) throw new Error(`Failed to ${action} comment (${res.status})`);
}

function CommentItem({
  node,
  isAdmin,
  onReply,
  onModerate,
}: {
  node: CommentNode;
  isAdmin: boolean;
  onReply: (parentId: string) => void;
  onModerate: (commentId: string, action: "hide" | "flag") => void;
}) {
  return (
    <li className="comment-item" data-comment-id={node.id}>
      <div className="comment-meta">
        <span className="comment-author">{sanitizeText(node.author)}</span>
        <span className="comment-date">{sanitizeText(node.createdAt)}</span>
        {node.flagged && <span className="comment-badge">Flagged</span>}
      </div>
      {node.hidden ? (
        <p className="comment-hidden">This comment has been hidden by a moderator.</p>
      ) : (
        <p className="comment-body">{sanitizeText(node.body)}</p>
      )}
      <div className="comment-actions">
        <button type="button" onClick={() => onReply(node.id)}>
          Reply
        </button>
        {isAdmin && (
          <>
            <button type="button" onClick={() => onModerate(node.id, "hide")}>
              {node.hidden ? "Unhide" : "Hide"}
            </button>
            <button type="button" onClick={() => onModerate(node.id, "flag")}>
              {node.flagged ? "Unflag" : "Flag"}
            </button>
          </>
        )}
      </div>
      {node.children.length > 0 && (
        <ul className="comment-children">
          {node.children.map((child) => (
            <CommentItem
              key={child.id}
              node={child}
              isAdmin={isAdmin}
              onReply={onReply}
              onModerate={onModerate}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function ProposalDiscussion({
  proposalId,
  isAdmin,
}: {
  proposalId: string;
  isAdmin: boolean;
}) {
  const [comments, setComments] = useState<ProposalComment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [body, setBody] = useState("");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchComments(proposalId)
      .then((list) => {
        if (!cancelled) setComments(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load comments.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [proposalId]);

  useEffect(() => load(), [load]);

  const tree = useMemo(() => buildCommentTree(comments), [comments]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = body.trim();
    if (!trimmed) return;
    setSubmitting(true);
    setError(null);
    try {
      const created = await postComment(proposalId, trimmed, replyTo);
      setComments((prev) => [...prev, created]);
      setBody("");
      setReplyTo(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to post comment.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleModerate(commentId: string, action: "hide" | "flag") {
    setError(null);
    try {
      await moderateComment(proposalId, commentId, action);
      setComments((prev) =>
        prev.map((c) =>
          c.id === commentId
            ? action === "hide"
              ? { ...c, hidden: !c.hidden }
              : { ...c, flagged: !c.flagged }
            : c,
        ),
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed to ${action} comment.`);
    }
  }

  return (
    <section className="proposal-discussion" aria-label="Discussion">
      <h2>Discussion</h2>
      {loading && <p role="status">Loading comments…</p>}
      {!loading && error && (
        <p role="alert" className="error-state">
          {sanitizeText(error)}
        </p>
      )}
      {!loading && tree.length === 0 && <p>No comments yet.</p>}
      {!loading && tree.length > 0 && (
        <ul className="comment-list">
          {tree.map((node) => (
            <CommentItem
              key={node.id}
              node={node}
              isAdmin={isAdmin}
              onReply={(parentId) => setReplyTo(parentId)}
              onModerate={handleModerate}
            />
          ))}
        </ul>
      )}
      <form className="comment-form" onSubmit={handleSubmit}>
        {replyTo && (
          <p className="comment-reply-indicator">
            Replying to comment {sanitizeText(replyTo)}{" "}
            <button type="button" onClick={() => setReplyTo(null)}>
              Cancel
            </button>
          </p>
        )}
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Write a comment…"
          aria-label="Comment body"
          rows={3}
        />
        <button type="submit" disabled={submitting || !body.trim()}>
          {submitting ? "Posting…" : "Post Comment"}
        </button>
      </form>
    </section>
  );
}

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
  const isAdmin = Boolean(
    (proposal as { isAdmin?: boolean } | undefined)?.isAdmin ??
      (typeof window !== "undefined" &&
        window.localStorage?.getItem("votechain.isAdmin") === "true"),
  );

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
      {id && <ProposalDiscussion proposalId={id} isAdmin={isAdmin} />}
    </>
  );
}

