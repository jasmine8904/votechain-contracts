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
 * CreateProposal page — issue #326
 *
 * Renders the proposal creation form and handles post-submit navigation.
 * On success the user is redirected to the proposal detail page for the
 * newly created proposal.  On cancel they are sent back to the proposals list.
 */

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CreateProposalForm } from '../components/CreateProposalForm';
import { useWallet } from '../context/WalletContext';

export interface CreateProposalResult {
  /** On-chain proposal id returned by the contract, when available. */
  proposalId?: string;
  /** Transaction hash of the create_proposal invocation. */
  txHash?: string;
}

export default function CreateProposal() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { address, network, isConnected, connect } = useWallet();
  const [successId, setSuccessId] = useState<string | null>(null);
  const [successTxHash, setSuccessTxHash] = useState<string | null>(null);

  function handleSuccess(result: string | CreateProposalResult) {
    const proposalId = typeof result === 'string' ? result : result.proposalId ?? '';
    const txHash = typeof result === 'string' ? null : result.txHash ?? null;

    setSuccessId(proposalId || txHash || 'pending');
    setSuccessTxHash(txHash);

    // Navigate to the proposal detail page if we got an id; otherwise list.
    if (proposalId) {
      navigate(`/proposals/${proposalId}`);
    } else {
      navigate('/');
    }
  }

  function handleCancel() {
    navigate('/');
  }

  // Render a brief success banner while redirect fires (avoids blank flash).
  if (successId) {
    return (
      <main style={pageStyles.main} aria-live="polite">
        <p style={pageStyles.successMsg}>
          {t('createProposal.successMessage', { id: successId })}
        </p>
        {successTxHash && (
          <p style={pageStyles.txHash}>
            {t('createProposal.txHashLabel', { hash: successTxHash })}
          </p>
        )}
      </main>
    );
  }

  // Prompt the user to connect a wallet before they can submit a proposal.
  if (!isConnected || !address) {
    return (
      <main style={pageStyles.main}>
        <section style={pageStyles.connectPrompt} aria-live="polite">
          <h1 style={pageStyles.connectTitle}>
            {t('createProposal.walletRequiredTitle')}
          </h1>
          <p style={pageStyles.connectText}>
            {t('createProposal.walletRequiredMessage')}
          </p>
          <button
            type="button"
            style={pageStyles.connectButton}
            onClick={() => {
              void connect();
            }}
          >
            {t('createProposal.connectWallet')}
          </button>
        </section>
      </main>
    );
  }

  return (
    <main style={pageStyles.main}>
      <CreateProposalForm
        walletAddress={address}
        network={network}
        onSuccess={handleSuccess}
        onCancel={handleCancel}
      />
    </main>
  );
}

const pageStyles: Record<string, React.CSSProperties> = {
  main: {
    padding: '32px 16px',
    background: '#121212',
    minHeight: '100vh',
  },
  successMsg: {
    color: '#66bb6a',
    fontSize: 16,
    textAlign: 'center',
    marginTop: 48,
  },
  txHash: {
    color: '#9e9e9e',
    fontSize: 13,
    textAlign: 'center',
    marginTop: 8,
    wordBreak: 'break-all',
  },
  connectPrompt: {
    maxWidth: 480,
    margin: '48px auto 0',
    padding: '24px',
    background: '#1e1e1e',
    borderRadius: 8,
    textAlign: 'center',
  },
  connectTitle: {
    color: '#ffffff',
    fontSize: 20,
    marginBottom: 12,
  },
  connectText: {
    color: '#bdbdbd',
    fontSize: 14,
    marginBottom: 20,
  },
  connectButton: {
    padding: '10px 20px',
    background: '#1976d2',
    color: '#ffffff',
    border: 'none',
    borderRadius: 4,
    fontSize: 14,
    cursor: 'pointer',
  },
};
