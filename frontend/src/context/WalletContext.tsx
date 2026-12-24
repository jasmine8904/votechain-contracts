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
 * WalletContext — global wallet state for FreighterWallet (issue #10).
 *
 * Provides: address, network, connected, connect(), disconnect()
 * Available application-wide via <WalletProvider> in main.tsx.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';

// ── Types ────────────────────────────────────────────────────

type FreighterApi = {
  isConnected: () => Promise<boolean>;
  getPublicKey: () => Promise<string>;
  getNetwork: () => Promise<string>;
  requestAccess: () => Promise<void>;
};

export interface WalletContextValue {
  /** Connected wallet public key, or null when disconnected */
  address: string | null;
  /** Stellar network reported by Freighter, or null */
  network: string | null;
  /** Whether the wallet is currently connected */
  connected: boolean;
  /** True while a connect() call is in flight */
  connecting: boolean;
  /** Last connection error message, or null */
  error: string | null;
  /** Delegate the connected address has delegated its vote to, or null */
  delegatedTo: string | null;
  /** True when the connected address has an active delegation */
  isDelegated: boolean;
  /** True while delegation state is being fetched */
  delegationLoading: boolean;
  /** Last delegation lookup error message, or null */
  delegationError: string | null;
  /** Configured contract admin public key, or null when unset */
  adminAddress: string | null;
  /** True when the connected wallet matches the configured admin address */
  isAdmin: boolean;
  /** Request wallet access and read address + network */
  connect: () => Promise<void>;
  /** Clear wallet state (no on-chain action needed for Freighter) */
  disconnect: () => void;
  /** Re-read the delegation state for the connected address */
  refreshDelegation: () => Promise<void>;
  /** Record a delegation target after a successful set_delegation call */
  setDelegatedTo: (delegate: string | null) => void;
}

/**
 * Reads the current delegation target for `address` from the contract.
 * Returns null when the voter has not delegated.
 */
export type DelegationFetcher = (address: string) => Promise<string | null>;

let delegationFetcher: DelegationFetcher | null = null;

/**
 * Register the on-chain delegation reader used by WalletProvider.
 * Called once at app bootstrap with the contract client.
 */
export function setDelegationFetcher(fetcher: DelegationFetcher | null): void {
  delegationFetcher = fetcher;
}

/**
 * Resolve the configured contract admin address.
 * Prefers VITE_ADMIN_STELLAR_ADDRESS, falling back to a backend-provided
 * value exposed on window.__VOTECHAIN_ADMIN_ADDRESS__.
 */
function getConfiguredAdminAddress(): string | null {
  const envValue = (
    import.meta as unknown as { env?: Record<string, string | undefined> }
  )?.env?.VITE_ADMIN_STELLAR_ADDRESS;
  const winValue = (window as unknown as Record<string, unknown>)
    .__VOTECHAIN_ADMIN_ADDRESS__;
  const candidate =
    typeof envValue === 'string' && envValue.trim()
      ? envValue
      : typeof winValue === 'string' && winValue.trim()
        ? winValue
        : null;
  return candidate ? candidate.trim() : null;
}

// ── Context ──────────────────────────────────────────────────

const WalletContext = createContext<WalletContextValue | null>(null);

function getFreighter(): FreighterApi | undefined {
  return (window as unknown as Record<string, unknown>).freighter as
    | FreighterApi
    | undefined;
}

// ── Provider ─────────────────────────────────────────────────

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [address, setAddress] = useState<string | null>(null);
  const [network, setNetwork] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [delegatedTo, setDelegatedToState] = useState<string | null>(null);
  const [delegationLoading, setDelegationLoading] = useState(false);
  const [delegationError, setDelegationError] = useState<string | null>(null);
  const [adminAddress, setAdminAddress] = useState<string | null>(() =>
    getConfiguredAdminAddress(),
  );

  // Keep the admin address in sync if it is injected after mount
  useEffect(() => {
    setAdminAddress(getConfiguredAdminAddress());
  }, []);

  // Restore session if Freighter is already connected
  useEffect(() => {
    const freighter = getFreighter();
    if (!freighter) return;
    freighter.isConnected().then((isConn) => {
      if (isConn) {
        freighter
          .getPublicKey()
          .then((addr) =>
            freighter.getNetwork().then((net) => {
              setAddress(addr);
              setNetwork(net);
              setConnected(true);
            }),
          )
          .catch(() => {/* silently ignore restore errors */});
      }
    });
  }, []);

  const connect = useCallback(async () => {
    const freighter = getFreighter();
    if (!freighter) {
      setError('Freighter extension not found. Please install it first.');
      return;
    }
    setConnecting(true);
    setError(null);
    try {
      await freighter.requestAccess();
      const addr = await freighter.getPublicKey();
      const net = await freighter.getNetwork();
      setAddress(addr);
      setNetwork(net);
      setConnected(true);
    } catch (e: unknown) {
      setError((e as { message?: string })?.message ?? 'Failed to connect wallet.');
    } finally {
      setConnecting(false);
    }
  }, []);

  const disconnect = useCallback(() => {
    setAddress(null);
    setNetwork(null);
    setConnected(false);
    setError(null);
    setDelegatedToState(null);
    setDelegationError(null);
  }, []);

  const refreshDelegation = useCallback(async () => {
    if (!address || !delegationFetcher) {
      setDelegatedToState(null);
      return;
    }
    setDelegationLoading(true);
    setDelegationError(null);
    try {
      const delegate = await delegationFetcher(address);
      setDelegatedToState(delegate ?? null);
    } catch (e: unknown) {
      setDelegationError(
        (e as { message?: string })?.message ?? 'Failed to read delegation state.',
      );
    } finally {
      setDelegationLoading(false);
    }
  }, [address]);

  const setDelegatedTo = useCallback((delegate: string | null) => {
    setDelegatedToState(delegate);
    setDelegationError(null);
  }, []);

  // Keep delegation state in sync with the connected address
  useEffect(() => {
    if (!address) {
      setDelegatedToState(null);
      setDelegationError(null);
      return;
    }
    void refreshDelegation();
  }, [address, refreshDelegation]);

  const isAdmin =
    connected &&
    !!address &&
    !!adminAddress &&
    address.trim() === adminAddress;

  const value: WalletContextValue = {
    address,
    network,
    connected,
    connecting,
    error,
    delegatedTo,
    isDelegated: delegatedTo !== null,
    delegationLoading,
    delegationError,
    adminAddress,
    isAdmin,
    connect,
    disconnect,
    refreshDelegation,
    setDelegatedTo,
  };

  return (
    <WalletContext.Provider value={value}>{children}</WalletContext.Provider>
  );
}

// ── Hook ─────────────────────────────────────────────────────

/**
 * useWallet — consume WalletContext.
 * Must be used inside <WalletProvider>.
 */
export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) {
    throw new Error('useWallet must be used within a WalletProvider');
  }
  return ctx;
}
