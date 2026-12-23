import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

export type NotificationType = 'passed' | 'rejected' | 'executed';

export interface Notification {
  id: string;
  proposalId: string;
  proposalTitle?: string;
  type: NotificationType;
  message: string;
  createdAt: number;
  read: boolean;
  dismissed: boolean;
}

interface NotificationContextValue {
  notifications: Notification[];
  unreadCount: number;
  markRead: (id: string) => void;
  dismiss: (id: string) => void;
  markAllRead: () => void;
  addNotification: (input: {
    proposalId: string;
    proposalTitle?: string;
    type: NotificationType;
    message?: string;
  }) => void;
  clearAll: () => void;
}

const STORAGE_KEY = 'notification-center:v1';
const STATUS_SNAPSHOT_KEY = 'notification-center:status-snapshot:v1';

const NotificationContext = createContext<NotificationContextValue | undefined>(
  undefined,
);

const STATUS_TO_TYPE: Record<string, NotificationType> = {
  passed: 'passed',
  rejected: 'rejected',
  executed: 'executed',
};

function normalizeStatus(status: unknown): string {
  return typeof status === 'string' ? status.trim().toLowerCase() : '';
}

function messageFor(type: NotificationType, title?: string): string {
  const label = title ? `"${title}"` : 'A proposal you follow';
  switch (type) {
    case 'passed':
      return `${label} has passed.`;
    case 'rejected':
      return `${label} has been rejected.`;
    case 'executed':
      return `${label} has been executed.`;
    default:
      return `${label} changed state.`;
  }
}

function readStoredNotifications(): Notification[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (n): n is Notification =>
        n &&
        typeof n === 'object' &&
        typeof n.id === 'string' &&
        typeof n.proposalId === 'string' &&
        typeof n.type === 'string',
    );
  } catch {
    return [];
  }
}

function readStatusSnapshot(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STATUS_SNAPSHOT_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeStatusSnapshot(snapshot: Record<string, string>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STATUS_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    // ignore storage failures
  }
}

function makeId(proposalId: string, type: NotificationType): string {
  return `${proposalId}:${type}`;
}

export interface NotificationProviderProps {
  children: React.ReactNode;
  /**
   * Optional list of proposal IDs the connected user created or voted on.
   * When provided, the provider polls their status and emits notifications
   * when they transition to Passed, Rejected, or Executed.
   */
  trackedProposalIds?: string[];
  /**
   * Optional fetcher returning the current status (and optional title) for a
   * proposal ID. Used together with `trackedProposalIds` to detect transitions.
   */
  fetchProposalStatus?: (
    proposalId: string,
  ) => Promise<{ status?: string; title?: string } | null | undefined>;
  /**
   * Polling interval in milliseconds for status checks. Defaults to 60s.
   */
  pollIntervalMs?: number;
}

export const NotificationProvider: React.FC<NotificationProviderProps> = ({
  children,
  trackedProposalIds,
  fetchProposalStatus,
  pollIntervalMs = 60_000,
}) => {
  const [notifications, setNotifications] = useState<Notification[]>(() =>
    readStoredNotifications(),
  );

  const trackedRef = useRef<string[]>(trackedProposalIds ?? []);
  const fetcherRef = useRef(fetchProposalStatus);
  const snapshotRef = useRef<Record<string, string>>(readStatusSnapshot());
  const mountedRef = useRef(true);

  trackedRef.current = trackedProposalIds ?? [];
  fetcherRef.current = fetchProposalStatus;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(notifications));
    } catch {
      // ignore storage failures
    }
  }, [notifications]);

  const addNotification = useCallback(
    (input: {
      proposalId: string;
      proposalTitle?: string;
      type: NotificationType;
      message?: string;
    }) => {
      const id = makeId(input.proposalId, input.type);
      setNotifications((prev) => {
        if (prev.some((n) => n.id === id)) {
          return prev;
        }
        const next: Notification = {
          id,
          proposalId: input.proposalId,
          proposalTitle: input.proposalTitle,
          type: input.type,
          message:
            input.message ?? messageFor(input.type, input.proposalTitle),
          createdAt: Date.now(),
          read: false,
          dismissed: false,
        };
        return [next, ...prev];
      });
    },
    [],
  );

  const markRead = useCallback((id: string) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, read: true } : n)),
    );
  }, []);

  const dismiss = useCallback((id: string) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, dismissed: true, read: true } : n)),
    );
  }, []);

  const markAllRead = useCallback(() => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  }, []);

  const clearAll = useCallback(() => {
    setNotifications([]);
  }, []);

  // Poll tracked proposals and emit notifications on state transitions.
  useEffect(() => {
    const fetcher = fetcherRef.current;
    if (!fetcher) return;

    let cancelled = false;

    const check = async () => {
      const ids = trackedRef.current;
      if (!ids || ids.length === 0) return;

      for (const proposalId of ids) {
        if (cancelled) return;
        try {
          const result = await fetcher(proposalId);
          if (cancelled || !result) continue;

          const status = normalizeStatus(result.status);
          if (!status) continue;

          const previous = snapshotRef.current[proposalId];
          snapshotRef.current[proposalId] = status;
          writeStatusSnapshot(snapshotRef.current);

          if (previous === status) continue;

          const type = STATUS_TO_TYPE[status];
          if (type) {
            addNotification({
              proposalId,
              proposalTitle: result.title,
              type,
            });
          }
        } catch {
          // ignore individual fetch failures
        }
      }
    };

    void check();
    const interval = window.setInterval(() => {
      void check();
    }, pollIntervalMs);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [addNotification, pollIntervalMs]);

  const visibleNotifications = useMemo(
    () => notifications.filter((n) => !n.dismissed),
    [notifications],
  );

  const unreadCount = useMemo(
    () => visibleNotifications.filter((n) => !n.read).length,
    [visibleNotifications],
  );

  const value = useMemo<NotificationContextValue>(
    () => ({
      notifications: visibleNotifications,
      unreadCount,
      markRead,
      dismiss,
      markAllRead,
      addNotification,
      clearAll,
    }),
    [
      visibleNotifications,
      unreadCount,
      markRead,
      dismiss,
      markAllRead,
      addNotification,
      clearAll,
    ],
  );

  return (
    <NotificationContext.Provider value={value}>
      {children}
    </NotificationContext.Provider>
  );
};

export function useNotifications(): NotificationContextValue {
  const ctx = useContext(NotificationContext);
  if (!ctx) {
    throw new Error(
      'useNotifications must be used within a NotificationProvider',
    );
  }
  return ctx;
}

export default NotificationContext;