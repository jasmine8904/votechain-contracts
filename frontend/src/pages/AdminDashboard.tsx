import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useWallet } from '../context/WalletContext';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';

type PendingParameterChange = {
  id: string;
  key: string;
  currentValue: string;
  proposedValue: string;
  proposedBy: string;
  proposedAt: string;
  effectiveAt?: string;
  status: 'pending' | 'approved' | 'executed' | 'cancelled';
};

type AdminStatus = {
  adminAddress: string;
  paused: boolean;
  pendingChanges: PendingParameterChange[];
};

type ActionState = {
  loading: boolean;
  error: string | null;
  success: string | null;
};

const initialActionState: ActionState = {
  loading: false,
  error: null,
  success: null,
};

function normalizeAddress(address: string | null | undefined): string {
  return (address ?? '').trim().toLowerCase();
}

function formatDate(value: string | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export default function AdminDashboard(): JSX.Element {
  const { address, connected, signMessage } = useWallet();
  const { token, setToken, clearToken } = useAuth();

  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState<boolean>(true);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [pauseAction, setPauseAction] = useState<ActionState>(initialActionState);
  const [transferAction, setTransferAction] = useState<ActionState>(initialActionState);
  const [rotateAction, setRotateAction] = useState<ActionState>(initialActionState);

  const [newAdminAddress, setNewAdminAddress] = useState<string>('');
  const [rotationReason, setRotationReason] = useState<string>('');

  const isAdmin = useMemo(() => {
    if (!connected || !address || !status?.adminAddress) return false;
    return normalizeAddress(address) === normalizeAddress(status.adminAddress);
  }, [connected, address, status?.adminAddress]);

  const ensureAdminToken = useCallback(async (): Promise<string> => {
    if (token) return token;

    if (!address) {
      throw new Error('Wallet not connected.');
    }

    const challengeResponse = await apiFetch('/api/admin/auth/challenge', {
      method: 'POST',
      body: JSON.stringify({ address }),
    });

    if (!challengeResponse.ok) {
      throw new Error('Failed to obtain admin authentication challenge.');
    }

    const challengeData = (await challengeResponse.json()) as { challenge: string };

    let signature: string;
    if (typeof signMessage === 'function') {
      signature = await signMessage(challengeData.challenge);
    } else {
      throw new Error('Wallet does not support message signing.');
    }

    const verifyResponse = await apiFetch('/api/admin/auth/verify', {
      method: 'POST',
      body: JSON.stringify({ address, signature }),
    });

    if (!verifyResponse.ok) {
      throw new Error('Admin authentication failed.');
    }

    const verifyData = (await verifyResponse.json()) as { token: string };
    setToken(verifyData.token);
    return verifyData.token;
  }, [token, address, signMessage, setToken]);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    try {
      const adminToken = await ensureAdminToken();
      const response = await apiFetch('/api/admin/status', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${adminToken}`,
        },
      });

      if (response.status === 401 || response.status === 403) {
        clearToken();
        throw new Error('Admin session expired. Please reconnect and try again.');
      }

      if (!response.ok) {
        throw new Error('Failed to load admin status.');
      }

      const data = (await response.json()) as AdminStatus;
      setStatus(data);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Failed to load admin status.');
    } finally {
      setStatusLoading(false);
    }
  }, [ensureAdminToken, clearToken]);

  useEffect(() => {
    if (!connected || !address) {
      setStatus(null);
      setStatusLoading(false);
      return;
    }
    void loadStatus();
  }, [connected, address, loadStatus]);

  const runAdminAction = useCallback(
    async (
      setAction: React.Dispatch<React.SetStateAction<ActionState>>,
      path: string,
      body: Record<string, unknown>,
      successMessage: string,
    ) => {
      setAction({ loading: true, error: null, success: null });
      try {
        const adminToken = await ensureAdminToken();
        const response = await apiFetch(path, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify(body),
        });

        if (response.status === 401 || response.status === 403) {
          clearToken();
          throw new Error('Admin session expired. Please reconnect and try again.');
        }

        if (!response.ok) {
          let message = 'Action failed.';
          try {
            const errorData = (await response.json()) as { message?: string; error?: string };
            message = errorData.message ?? errorData.error ?? message;
          } catch {
            // ignore parse errors
          }
          throw new Error(message);
        }

        setAction({ loading: false, error: null, success: successMessage });
        await loadStatus();
      } catch (err) {
        setAction({
          loading: false,
          error: err instanceof Error ? err.message : 'Action failed.',
          success: null,
        });
      }
    },
    [ensureAdminToken, clearToken, loadStatus],
  );

  const handlePauseToggle = useCallback(() => {
    if (!status) return;
    const nextPaused = !status.paused;
    void runAdminAction(
      setPauseAction,
      nextPaused ? '/api/admin/pause' : '/api/admin/unpause',
      { paused: nextPaused },
      nextPaused ? 'Contract paused.' : 'Contract unpaused.',
    );
  }, [status, runAdminAction]);

  const handleTransferAdmin = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const trimmed = newAdminAddress.trim();
      if (!trimmed) {
        setTransferAction({ loading: false, error: 'Enter the new admin address.', success: null });
        return;
      }
      void runAdminAction(
        setTransferAction,
        '/api/admin/transfer-admin',
        { newAdminAddress: trimmed },
        'Admin transfer submitted.',
      );
    },
    [newAdminAddress, runAdminAction],
  );

  const handleRotateKeys = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      void runAdminAction(
        setRotateAction,
        '/api/admin/rotate-keys',
        { reason: rotationReason.trim() || undefined },
        'Key rotation submitted.',
      );
    },
    [rotationReason, runAdminAction],
  );

  if (!connected || !address) {
    return (
      <main className="admin-dashboard">
        <section className="admin-dashboard__unauthorized" role="alert">
          <h1>Admin Dashboard</h1>
          <p>Connect the contract admin wallet to access this page.</p>
        </section>
      </main>
    );
  }

  if (statusLoading && !status) {
    return (
      <main className="admin-dashboard">
        <section className="admin-dashboard__loading" aria-busy="true">
          <h1>Admin Dashboard</h1>
          <p>Loading admin status…</p>
        </section>
      </main>
    );
  }

  if (statusError && !status) {
    return (
      <main className="admin-dashboard">
        <section className="admin-dashboard__error" role="alert">
          <h1>Admin Dashboard</h1>
          <p>{statusError}</p>
          <button type="button" onClick={() => void loadStatus()}>
            Retry
          </button>
        </section>
      </main>
    );
  }

  if (!isAdmin) {
    return (
      <main className="admin-dashboard">
        <section className="admin-dashboard__unauthorized" role="alert">
          <h1>Admin Dashboard</h1>
          <p>
            This page is restricted to the contract admin wallet. Connected wallet:{' '}
            <code>{address}</code>
          </p>
        </section>
      </main>
    );
  }

  return (
    <main className="admin-dashboard">
      <header className="admin-dashboard__header">
        <h1>Admin Dashboard</h1>
        <p>
          Connected as <code>{address}</code>
        </p>
        <button type="button" onClick={() => void loadStatus()} disabled={statusLoading}>
          {statusLoading ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>

      {statusError && (
        <div className="admin-dashboard__error" role="alert">
          {statusError}
        </div>
      )}

      <section className="admin-dashboard__section" aria-labelledby="pending-params-heading">
        <h2 id="pending-params-heading">Pending Parameter Changes</h2>
        {status && status.pendingChanges.length === 0 ? (
          <p>No pending parameter changes.</p>
        ) : (
          <table className="admin-dashboard__table">
            <thead>
              <tr>
                <th>Key</th>
                <th>Current</th>
                <th>Proposed</th>
                <th>Proposed By</th>
                <th>Proposed At</th>
                <th>Effective At</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {status?.pendingChanges.map((change) => (
                <tr key={change.id}>
                  <td>{change.key}</td>
                  <td>{change.currentValue}</td>
                  <td>{change.proposedValue}</td>
                  <td>
                    <code>{change.proposedBy}</code>
                  </td>
                  <td>{formatDate(change.proposedAt)}</td>
                  <td>{formatDate(change.effectiveAt)}</td>
                  <td>{change.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="admin-dashboard__section" aria-labelledby="pause-heading">
        <h2 id="pause-heading">Contract Pause</h2>
        <p>
          Current state: <strong>{status?.paused ? 'Paused' : 'Active'}</strong>
        </p>
        <button type="button" onClick={handlePauseToggle} disabled={pauseAction.loading}>
          {pauseAction.loading
            ? 'Submitting…'
            : status?.paused
              ? 'Unpause Contract'
              : 'Pause Contract'}
        </button>
        {pauseAction.error && (
          <p className="admin-dashboard__action-error" role="alert">
            {pauseAction.error}
          </p>
        )}
        {pauseAction.success && (
          <p className="admin-dashboard__action-success" role="status">
            {pauseAction.success}
          </p>
        )}
      </section>

      <section className="admin-dashboard__section" aria-labelledby="transfer-heading">
        <h2 id="transfer-heading">Transfer Admin</h2>
        <form onSubmit={handleTransferAdmin}>
          <label htmlFor="new-admin-address">New admin address</label>
          <input
            id="new-admin-address"
            type="text"
            value={newAdminAddress}
            onChange={(event) => setNewAdminAddress(event.target.value)}
            placeholder="G..."
            disabled={transferAction.loading}
          />
          <button type="submit" disabled={transferAction.loading}>
            {transferAction.loading ? 'Submitting…' : 'Transfer Admin'}
          </button>
        </form>
        {transferAction.error && (
          <p className="admin-dashboard__action-error" role="alert">
            {transferAction.error}
          </p>
        )}
        {transferAction.success && (
          <p className="admin-dashboard__action-success" role="status">
            {transferAction.success}
          </p>
        )}
      </section>

      <section className="admin-dashboard__section" aria-labelledby="rotate-heading">
        <h2 id="rotate-heading">Rotate Keys</h2>
        <form onSubmit={handleRotateKeys}>
          <label htmlFor="rotation-reason">Reason (optional)</label>
          <input
            id="rotation-reason"
            type="text"
            value={rotationReason}
            onChange={(event) => setRotationReason(event.target.value)}
            placeholder="Scheduled rotation"
            disabled={rotateAction.loading}
          />
          <button type="submit" disabled={rotateAction.loading}>
            {rotateAction.loading ? 'Submitting…' : 'Rotate Keys'}
          </button>
        </form>
        {rotateAction.error && (
          <p className="admin-dashboard__action-error" role="alert">
            {rotateAction.error}
          </p>
        )}
        {rotateAction.success && (
          <p className="admin-dashboard__action-success" role="status">
            {rotateAction.success}
          </p>
        )}
      </section>
    </main>
  );
}