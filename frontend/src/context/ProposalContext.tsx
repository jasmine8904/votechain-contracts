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

/**
 * ProposalContext — global proposal data store (issue #10).
 *
 * Provides: proposals, loading, error, refresh()
 * Fetches proposals from the backend API which queries the on-chain contract.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import type { Proposal, ProposalState } from '../types';

// ── Types ────────────────────────────────────────────────────

export type GovernanceEventType =
  | 'proposal_created'
  | 'voting_start'
  | 'voting_end'
  | 'activation';

export interface GovernanceEvent {
  /** Stable unique identifier for the event */
  id: string;
  /** Proposal this event belongs to */
  proposalId: string;
  /** Proposal title, for display in calendar entries */
  proposalTitle: string;
  /** Kind of governance event */
  type: GovernanceEventType;
  /** ISO-8601 timestamp of the event */
  date: string;
  /** Current state of the related proposal */
  proposalState: ProposalState;
}

export interface ProposalContextValue {
  /** All loaded proposals */
  proposals: Proposal[];
  /** Governance calendar events derived from the loaded proposals */
  governanceEvents: GovernanceEvent[];
  /** True while the initial or refresh fetch is in flight */
  loading: boolean;
  /** Fetch error message, or null */
  error: string | null;
  /** Manually trigger a re-fetch */
  refresh: () => Promise<void>;
}

// ── Context ──────────────────────────────────────────────────

const ProposalContext = createContext<ProposalContextValue | null>(null);

// ── Helpers to transform backend/RawProposal to frontend Proposal ────────────────────────────

interface RawProposal {
  id: number;
  title: string;
  proposer: string;
  description: string;
  votes_yes: number;
  votes_no: number;
  votes_abstain: number;
  quorum: number;
  start_time: number;
  end_time: number;
  state: ProposalState;
  execute_after: number;
}

function transformProposal(raw: RawProposal): Proposal {
  const totalWeight = raw.votes_yes + raw.votes_no + raw.votes_abstain;
  return {
    id: String(raw.id),
    title: raw.title,
    description: raw.description || '',
    proposer: raw.proposer,
    state: raw.state,
    createdAt: new Date(raw.start_time * 1000).toISOString(),
    endAt: new Date(raw.end_time * 1000).toISOString(),
    quorum: raw.quorum,
    votesCount: 0,
    totalWeight,
    votes: [],
    tags: [],
  };
}

// ── Governance calendar event derivation ─────────────────────

/**
 * Derive governance calendar events (proposal creation, voting start,
 * voting end, and parameter-change activation) from the loaded proposals.
 * Exported so the calendar can also recompute events from a filtered list.
 */
export function deriveGovernanceEvents(proposals: Proposal[]): GovernanceEvent[] {
  const events: GovernanceEvent[] = [];

  for (const proposal of proposals) {
    const base = {
      proposalId: proposal.id,
      proposalTitle: proposal.title,
      proposalState: proposal.state,
    };

    // Proposal creation / voting start (createdAt mirrors the on-chain start_time)
    if (proposal.createdAt) {
      events.push({
        ...base,
        id: `${proposal.id}:proposal_created`,
        type: 'proposal_created',
        date: proposal.createdAt,
      });
      events.push({
        ...base,
        id: `${proposal.id}:voting_start`,
        type: 'voting_start',
        date: proposal.createdAt,
      });
    }

    // Voting end
    if (proposal.endAt) {
      events.push({
        ...base,
        id: `${proposal.id}:voting_end`,
        type: 'voting_end',
        date: proposal.endAt,
      });
    }

    // Parameter-change activation (execute_after), when present on the proposal
    const activation = (proposal as Proposal & { executeAfter?: string }).executeAfter;
    if (activation) {
      events.push({
        ...base,
        id: `${proposal.id}:activation`,
        type: 'activation',
        date: activation,
      });
    }
  }

  return events.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
}

// ── Fetcher (calls backend API which queries the contract) ──────────────────────────────

async function fetchProposals(): Promise<Proposal[]> {
  const base = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';
  const res = await fetch(`${base}/api/proposals`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  }
  const data = await res.json();
  const rawProposals: RawProposal[] = Array.isArray(data) ? data : data.data ?? [];
  return rawProposals.map(transformProposal);
}

// ── Provider ─────────────────────────────────────────────────

interface ProposalProviderProps {
  children: React.ReactNode;
  /**
   * Optional fetcher override — injected by unit tests to control the data
   * source without MSW or network calls (issue #302).
   * Defaults to the internal `fetchProposals` function.
   */
  fetcher?: () => Promise<Proposal[]>;
}

export function ProposalProvider({ children, fetcher }: ProposalProviderProps) {
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = fetcher ?? fetchProposals;

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await load();
      setProposals(data);
    } catch (e: unknown) {
      setError((e as { message?: string })?.message ?? 'Failed to fetch proposals.');
    } finally {
      setLoading(false);
    }
  }, [load]);

  // Fetch on mount
  useEffect(() => {
    refresh();
  }, [refresh]);

  const governanceEvents = React.useMemo(
    () => deriveGovernanceEvents(proposals),
    [proposals],
  );

  const value: ProposalContextValue = {
    proposals,
    governanceEvents,
    loading,
    error,
    refresh,
  };

  return (
    <ProposalContext.Provider value={value}>{children}</ProposalContext.Provider>
  );
}

// ── Hook ─────────────────────────────────────────────────────

/**
 * useProposals — consume ProposalContext.
 * Must be used inside <ProposalProvider>.
 */
export function useProposals(): ProposalContextValue {
  const ctx = useContext(ProposalContext);
  if (!ctx) {
    throw new Error('useProposals must be used within a ProposalProvider');
  }
  return ctx;
}
