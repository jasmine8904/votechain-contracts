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

import type { Proposal } from './types';

export type GovernanceEventType = 'creation' | 'voting-start' | 'voting-end' | 'activation';

export interface GovernanceCalendarEvent {
  id: string;
  proposalId: string;
  proposalTitle: string;
  type: GovernanceEventType;
  /** ISO-8601 timestamp (UTC) used for time zone aware rendering. */
  timestamp: string;
  status: Proposal['state'];
  description: string;
}

export const sampleProposals: Proposal[] = [
  {
    id: 'P-101',
    title: 'Launch cross-chain governance module',
    description: 'Enable cross-chain voting and proposal execution for greater participation.',
    state: 'Active',
    createdAt: '2026-04-10',
    endAt: '2026-05-08',
    votesCount: 68,
    totalWeight: 7120,
    votes: [
      { address: 'GCFX4Q...', type: 'For', weight: 1920, votedAt: '2026-04-14' },
      { address: 'GB3K7J...', type: 'Against', weight: 320, votedAt: '2026-04-16' },
      { address: 'GDQNS6...', type: 'For', weight: 120, votedAt: '2026-04-18' }
    ]
  },
  {
    id: 'P-102',
    title: 'Reduce proposal quorum threshold',
    description: 'Lower the quorum required to finalise proposals and improve governance velocity.',
    state: 'Passed',
    createdAt: '2026-02-02',
    endAt: '2026-02-20',
    votesCount: 112,
    totalWeight: 11240,
    votes: [
      { address: 'GCFX4Q...', type: 'For', weight: 2300, votedAt: '2026-02-05' },
      { address: 'GB3K7J...', type: 'For', weight: 1800, votedAt: '2026-02-06' }
    ]
  },
  {
    id: 'P-103',
    title: 'Add vote delegation support',
    description: 'Allow token holders to delegate their voting power to trusted delegates.',
    state: 'Rejected',
    createdAt: '2026-01-15',
    endAt: '2026-02-01',
    votesCount: 41,
    totalWeight: 5410,
    votes: [
      { address: 'GCFX4Q...', type: 'Against', weight: 720, votedAt: '2026-01-20' },
      { address: 'GDQNS6...', type: 'For', weight: 510, votedAt: '2026-01-18' }
    ]
  },
  {
    id: 'P-104',
    title: 'Enable finalized execution notifications',
    description: 'Send on-chain notifications when proposals are executed or cancelled.',
    state: 'Executed',
    createdAt: '2025-12-05',
    endAt: '2025-12-25',
    votesCount: 89,
    totalWeight: 9690,
    votes: [
      { address: 'GB3K7J...', type: 'For', weight: 980, votedAt: '2025-12-12' },
      { address: 'GDQNS6...', type: 'For', weight: 450, votedAt: '2025-12-14' }
    ]
  },
  {
    id: 'P-105',
    title: 'Improve token minting authorisation flow',
    description: 'Refine the authorization flow for token minting and burn operations.',
    state: 'Cancelled',
    createdAt: '2025-11-20',
    endAt: '2025-12-10',
    votesCount: 25,
    totalWeight: 2400,
    votes: [
      { address: 'GCFX4Q...', type: 'Abstain', weight: 140, votedAt: '2025-11-22' }
    ]
  }
];

export const sampleGovernanceEvents: GovernanceCalendarEvent[] = [
  {
    id: 'P-101-creation',
    proposalId: 'P-101',
    proposalTitle: 'Launch cross-chain governance module',
    type: 'creation',
    timestamp: '2026-04-10T09:00:00Z',
    status: 'Active',
    description: 'Proposal P-101 submitted for review.'
  },
  {
    id: 'P-101-voting-start',
    proposalId: 'P-101',
    proposalTitle: 'Launch cross-chain governance module',
    type: 'voting-start',
    timestamp: '2026-04-12T00:00:00Z',
    status: 'Active',
    description: 'Voting opens for proposal P-101.'
  },
  {
    id: 'P-101-voting-end',
    proposalId: 'P-101',
    proposalTitle: 'Launch cross-chain governance module',
    type: 'voting-end',
    timestamp: '2026-05-08T23:59:59Z',
    status: 'Active',
    description: 'Voting closes for proposal P-101.'
  },
  {
    id: 'P-102-creation',
    proposalId: 'P-102',
    proposalTitle: 'Reduce proposal quorum threshold',
    type: 'creation',
    timestamp: '2026-02-02T10:30:00Z',
    status: 'Passed',
    description: 'Proposal P-102 submitted for review.'
  },
  {
    id: 'P-102-voting-start',
    proposalId: 'P-102',
    proposalTitle: 'Reduce proposal quorum threshold',
    type: 'voting-start',
    timestamp: '2026-02-04T00:00:00Z',
    status: 'Passed',
    description: 'Voting opens for proposal P-102.'
  },
  {
    id: 'P-102-voting-end',
    proposalId: 'P-102',
    proposalTitle: 'Reduce proposal quorum threshold',
    type: 'voting-end',
    timestamp: '2026-02-20T23:59:59Z',
    status: 'Passed',
    description: 'Voting closes for proposal P-102.'
  },
  {
    id: 'P-102-activation',
    proposalId: 'P-102',
    proposalTitle: 'Reduce proposal quorum threshold',
    type: 'activation',
    timestamp: '2026-02-27T00:00:00Z',
    status: 'Passed',
    description: 'Parameter change from P-102 takes effect.'
  },
  {
    id: 'P-103-creation',
    proposalId: 'P-103',
    proposalTitle: 'Add vote delegation support',
    type: 'creation',
    timestamp: '2026-01-15T08:15:00Z',
    status: 'Rejected',
    description: 'Proposal P-103 submitted for review.'
  },
  {
    id: 'P-103-voting-start',
    proposalId: 'P-103',
    proposalTitle: 'Add vote delegation support',
    type: 'voting-start',
    timestamp: '2026-01-17T00:00:00Z',
    status: 'Rejected',
    description: 'Voting opens for proposal P-103.'
  },
  {
    id: 'P-103-voting-end',
    proposalId: 'P-103',
    proposalTitle: 'Add vote delegation support',
    type: 'voting-end',
    timestamp: '2026-02-01T23:59:59Z',
    status: 'Rejected',
    description: 'Voting closes for proposal P-103.'
  },
  {
    id: 'P-104-creation',
    proposalId: 'P-104',
    proposalTitle: 'Enable finalized execution notifications',
    type: 'creation',
    timestamp: '2025-12-05T11:00:00Z',
    status: 'Executed',
    description: 'Proposal P-104 submitted for review.'
  },
  {
    id: 'P-104-voting-start',
    proposalId: 'P-104',
    proposalTitle: 'Enable finalized execution notifications',
    type: 'voting-start',
    timestamp: '2025-12-07T00:00:00Z',
    status: 'Executed',
    description: 'Voting opens for proposal P-104.'
  },
  {
    id: 'P-104-voting-end',
    proposalId: 'P-104',
    proposalTitle: 'Enable finalized execution notifications',
    type: 'voting-end',
    timestamp: '2025-12-25T23:59:59Z',
    status: 'Executed',
    description: 'Voting closes for proposal P-104.'
  },
  {
    id: 'P-104-activation',
    proposalId: 'P-104',
    proposalTitle: 'Enable finalized execution notifications',
    type: 'activation',
    timestamp: '2026-01-02T00:00:00Z',
    status: 'Executed',
    description: 'Executed proposal P-104 is activated on-chain.'
  },
  {
    id: 'P-105-creation',
    proposalId: 'P-105',
    proposalTitle: 'Improve token minting authorisation flow',
    type: 'creation',
    timestamp: '2025-11-20T13:45:00Z',
    status: 'Cancelled',
    description: 'Proposal P-105 submitted for review.'
  },
  {
    id: 'P-105-voting-start',
    proposalId: 'P-105',
    proposalTitle: 'Improve token minting authorisation flow',
    type: 'voting-start',
    timestamp: '2025-11-22T00:00:00Z',
    status: 'Cancelled',
    description: 'Voting opens for proposal P-105.'
  },
  {
    id: 'P-105-voting-end',
    proposalId: 'P-105',
    proposalTitle: 'Improve token minting authorisation flow',
    type: 'voting-end',
    timestamp: '2025-12-10T23:59:59Z',
    status: 'Cancelled',
    description: 'Voting closes for proposal P-105.'
  }
];
