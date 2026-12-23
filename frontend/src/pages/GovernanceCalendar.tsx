import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useProposalContext } from '../context/ProposalContext';
import type { Proposal } from '../types/proposal';

type EventType = 'creation' | 'votingStart' | 'votingEnd' | 'activation';

interface GovernanceEvent {
  id: string;
  proposalId: string;
  proposalTitle: string;
  status: string;
  type: EventType;
  date: Date;
}

const EVENT_TYPE_LABELS: Record<EventType, string> = {
  creation: 'Proposal Created',
  votingStart: 'Voting Start',
  votingEnd: 'Voting End',
  activation: 'Parameter Activation',
};

const EVENT_TYPE_COLORS: Record<EventType, string> = {
  creation: '#6366f1',
  votingStart: '#10b981',
  votingEnd: '#f59e0b',
  activation: '#ef4444',
};

const STATUS_OPTIONS = ['all', 'active', 'pending', 'passed', 'rejected', 'executed', 'cancelled'];

function getTimeZoneOptions(): string[] {
  const fallback = [
    'UTC',
    'America/New_York',
    'America/Chicago',
    'America/Denver',
    'America/Los_Angeles',
    'Europe/London',
    'Europe/Berlin',
    'Asia/Tokyo',
    'Asia/Singapore',
    'Australia/Sydney',
  ];
  try {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    if (typeof intl.supportedValuesOf === 'function') {
      const zones = intl.supportedValuesOf('timeZone');
      if (Array.isArray(zones) && zones.length > 0) {
        return zones;
      }
    }
  } catch {
    // fall through to fallback list
  }
  return fallback;
}

function toDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') {
    const d = new Date(value < 1e12 ? value * 1000 : value);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === 'string') {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function formatDate(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function formatDayKey(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function formatDayHeading(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function buildEvents(proposals: Proposal[]): GovernanceEvent[] {
  const events: GovernanceEvent[] = [];

  for (const proposal of proposals) {
    const p = proposal as Proposal & {
      createdAt?: unknown;
      created_at?: unknown;
      votingStart?: unknown;
      voting_start?: unknown;
      startTime?: unknown;
      votingEnd?: unknown;
      voting_end?: unknown;
      endTime?: unknown;
      activationDate?: unknown;
      activation_date?: unknown;
      executionTime?: unknown;
      executedAt?: unknown;
    };

    const title = p.title ?? p.name ?? `Proposal #${p.id}`;
    const status = String(p.status ?? 'unknown').toLowerCase();

    const creation = toDate(p.createdAt ?? p.created_at);
    const votingStart = toDate(p.votingStart ?? p.voting_start ?? p.startTime);
    const votingEnd = toDate(p.votingEnd ?? p.voting_end ?? p.endTime);
    const activation = toDate(p.activationDate ?? p.activation_date ?? p.executionTime ?? p.executedAt);

    const push = (type: EventType, date: Date | null) => {
      if (!date) return;
      events.push({
        id: `${p.id}-${type}`,
        proposalId: String(p.id),
        proposalTitle: title,
        status,
        type,
        date,
      });
    };

    push('creation', creation);
    push('votingStart', votingStart);
    push('votingEnd', votingEnd);
    push('activation', activation);
  }

  return events.sort((a, b) => a.date.getTime() - b.date.getTime());
}

const GovernanceCalendar: React.FC = () => {
  const { proposals, loading, error, refresh } = useProposalContext() as {
    proposals: Proposal[];
    loading?: boolean;
    error?: string | null;
    refresh?: () => void;
  };

  const timeZoneOptions = useMemo(() => getTimeZoneOptions(), []);
  const [timeZone, setTimeZone] = useState<string>(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  });
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [eventTypeFilter, setEventTypeFilter] = useState<string>('all');
  const [showPast, setShowPast] = useState<boolean>(true);

  const allEvents = useMemo(() => buildEvents(proposals ?? []), [proposals]);

  const filteredEvents = useMemo(() => {
    return allEvents.filter((event) => {
      if (statusFilter !== 'all' && event.status !== statusFilter) return false;
      if (eventTypeFilter !== 'all' && event.type !== eventTypeFilter) return false;
      return true;
    });
  }, [allEvents, statusFilter, eventTypeFilter]);

  const now = Date.now();

  const upcomingEvents = useMemo(
    () => filteredEvents.filter((e) => e.date.getTime() >= now),
    [filteredEvents, now],
  );

  const pastEvents = useMemo(
    () => filteredEvents.filter((e) => e.date.getTime() < now).reverse(),
    [filteredEvents, now],
  );

  const groupByDay = (events: GovernanceEvent[]) => {
    const groups = new Map<string, GovernanceEvent[]>();
    for (const event of events) {
      const key = formatDayKey(event.date, timeZone);
      const existing = groups.get(key);
      if (existing) {
        existing.push(event);
      } else {
        groups.set(key, [event]);
      }
    }
    return Array.from(groups.entries());
  };

  const renderEventList = (events: GovernanceEvent[]) => {
    if (events.length === 0) {
      return <p className="governance-calendar__empty">No events to display.</p>;
    }

    const groups = groupByDay(events);

    return (
      <div className="governance-calendar__days">
        {groups.map(([dayKey, dayEvents]) => (
          <section key={dayKey} className="governance-calendar__day">
            <h3 className="governance-calendar__day-heading">
              {formatDayHeading(dayEvents[0].date, timeZone)}
            </h3>
            <ul className="governance-calendar__event-list">
              {dayEvents.map((event) => (
                <li key={event.id} className="governance-calendar__event">
                  <span
                    className="governance-calendar__event-dot"
                    style={{ backgroundColor: EVENT_TYPE_COLORS[event.type] }}
                    aria-hidden="true"
                  />
                  <div className="governance-calendar__event-body">
                    <Link
                      to={`/proposals/${event.proposalId}`}
                      className="governance-calendar__event-link"
                    >
                      {event.proposalTitle}
                    </Link>
                    <div className="governance-calendar__event-meta">
                      <span className="governance-calendar__event-type">
                        {EVENT_TYPE_LABELS[event.type]}
                      </span>
                      <span className="governance-calendar__event-separator">·</span>
                      <span className="governance-calendar__event-time">
                        {formatDate(event.date, timeZone)}
                      </span>
                      <span className="governance-calendar__event-separator">·</span>
                      <span className={`governance-calendar__event-status status-${event.status}`}>
                        {event.status}
                      </span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    );
  };

  return (
    <div className="governance-calendar">
      <header className="governance-calendar__header">
        <div>
          <h1 className="governance-calendar__title">Governance Calendar</h1>
          <p className="governance-calendar__subtitle">
            Track proposal creation, voting windows, and parameter-change activation dates.
          </p>
        </div>
        {typeof refresh === 'function' && (
          <button
            type="button"
            className="governance-calendar__refresh"
            onClick={() => refresh()}
            disabled={loading}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        )}
      </header>

      <div className="governance-calendar__controls">
        <label className="governance-calendar__control">
          <span>Time zone</span>
          <select
            value={timeZone}
            onChange={(e) => setTimeZone(e.target.value)}
            aria-label="Select time zone"
          >
            {timeZoneOptions.map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </select>
        </label>

        <label className="governance-calendar__control">
          <span>Proposal status</span>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by proposal status"
          >
            {STATUS_OPTIONS.map((status) => (
              <option key={status} value={status}>
                {status === 'all' ? 'All statuses' : status}
              </option>
            ))}
          </select>
        </label>

        <label className="governance-calendar__control">
          <span>Event type</span>
          <select
            value={eventTypeFilter}
            onChange={(e) => setEventTypeFilter(e.target.value)}
            aria-label="Filter by event type"
          >
            <option value="all">All event types</option>
            {(Object.keys(EVENT_TYPE_LABELS) as EventType[]).map((type) => (
              <option key={type} value={type}>
                {EVENT_TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </label>

        <label className="governance-calendar__control governance-calendar__control--checkbox">
          <input
            type="checkbox"
            checked={showPast}
            onChange={(e) => setShowPast(e.target.checked)}
          />
          <span>Show past events</span>
        </label>
      </div>

      {error && (
        <div className="governance-calendar__error" role="alert">
          Failed to load governance events: {error}
        </div>
      )}

      {loading && allEvents.length === 0 ? (
        <p className="governance-calendar__loading">Loading governance events…</p>
      ) : (
        <>
          <section className="governance-calendar__section">
            <h2 className="governance-calendar__section-title">
              Upcoming events ({upcomingEvents.length})
            </h2>
            {renderEventList(upcomingEvents)}
          </section>

          {showPast && (
            <section className="governance-calendar__section">
              <h2 className="governance-calendar__section-title">
                Past events ({pastEvents.length})
              </h2>
              {renderEventList(pastEvents)}
            </section>
          )}
        </>
      )}
    </div>
  );
};

export default GovernanceCalendar;