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

import React, { useState, useRef, useEffect } from 'react';
import { NavLink } from 'react-router-dom';
import { useNotifications } from '../context/NotificationContext';

interface NavHeaderProps {
  walletSlot?: React.ReactNode;
}

/**
 * NavHeader — responsive navigation header that collapses to a
 * hamburger menu on viewports narrower than 600 px (issue #12).
 */
export function NavHeader({ walletSlot }: NavHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const {
    notifications,
    unreadCount,
    markAsRead,
    markAllAsRead,
    dismiss,
  } = useNotifications();

  // Close menu when focus leaves the nav area
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (navRef.current && !navRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      if (
        panelRef.current &&
        bellRef.current &&
        !panelRef.current.contains(e.target as Node) &&
        !bellRef.current.contains(e.target as Node)
      ) {
        setNotificationsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Close on Escape
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (notificationsOpen) {
          setNotificationsOpen(false);
          bellRef.current?.focus();
        }
        setMenuOpen(false);
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [notificationsOpen]);

  return (
    <header className="site-header" ref={navRef as React.Ref<HTMLElement>}>
      <div className="container">
        <div className="header-inner">
          <a href="/" className="logo" aria-label="VoteChain home">
            <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
              <circle cx="11" cy="11" r="10" stroke="currentColor" strokeWidth="2" />
              <path d="M7 11l3 3 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            VoteChain
          </a>

          {/* Desktop navigation */}
          <nav className="desktop-nav" aria-label="Main navigation">
            <ul className="nav-list">
              <li><NavLink to="/" end className={({ isActive }) => isActive ? 'nav-active' : undefined}>Proposals</NavLink></li>
              <li><NavLink to="/leaderboard" className={({ isActive }) => isActive ? 'nav-active' : undefined}>Leaderboard</NavLink></li>
              <li><NavLink to="/dashboard" className={({ isActive }) => isActive ? 'nav-active' : undefined}>Dashboard</NavLink></li>
              <li><NavLink to="/history" className={({ isActive }) => isActive ? 'nav-active' : undefined}>Vote History</NavLink></li>
              <li><NavLink to="/calendar" className={({ isActive }) => isActive ? 'nav-active' : undefined}>Calendar</NavLink></li>
              <li><NavLink to="/profile" className={({ isActive }) => isActive ? 'nav-active' : undefined}>Profile</NavLink></li>
            </ul>
          </nav>

          <div className="header-actions">
            {/* Notification bell */}
            <div className="notification-bell-wrapper">
              <button
                ref={bellRef}
                type="button"
                className="notification-bell-btn"
                aria-label={
                  unreadCount > 0
                    ? `Notifications, ${unreadCount} unread`
                    : 'Notifications'
                }
                aria-haspopup="true"
                aria-expanded={notificationsOpen}
                aria-controls="notification-panel"
                onClick={() => setNotificationsOpen((v) => !v)}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M13.73 21a2 2 0 01-3.46 0"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                {unreadCount > 0 && (
                  <span className="notification-badge" aria-hidden="true">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
              </button>

              {notificationsOpen && (
                <div
                  id="notification-panel"
                  ref={panelRef}
                  className="notification-panel"
                  role="region"
                  aria-label="Notifications"
                >
                  <div className="notification-panel-header">
                    <span>Notifications</span>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        className="notification-mark-all"
                        onClick={() => markAllAsRead()}
                      >
                        Mark all read
                      </button>
                    )}
                  </div>

                  {notifications.length === 0 ? (
                    <p className="notification-empty">No notifications</p>
                  ) : (
                    <ul className="notification-list">
                      {notifications.map((n) => (
                        <li
                          key={n.id}
                          className={`notification-item${n.read ? '' : ' notification-item--unread'}`}
                        >
                          <div className="notification-item-body">
                            <p className="notification-item-title">{n.title}</p>
                            {n.message && (
                              <p className="notification-item-message">{n.message}</p>
                            )}
                          </div>
                          <div className="notification-item-actions">
                            {!n.read && (
                              <button
                                type="button"
                                className="notification-mark-read"
                                aria-label={`Mark "${n.title}" as read`}
                                onClick={() => markAsRead(n.id)}
                              >
                                Mark read
                              </button>
                            )}
                            <button
                              type="button"
                              className="notification-dismiss"
                              aria-label={`Dismiss "${n.title}"`}
                              onClick={() => dismiss(n.id)}
                            >
                              Dismiss
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {walletSlot}

            {/* Hamburger button — visible only on mobile */}
            <button
              className="hamburger-btn"
              aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={menuOpen}
              aria-controls="mobile-menu"
              onClick={() => setMenuOpen((v) => !v)}
            >
              <span className="hamburger-bar" />
              <span className="hamburger-bar" />
              <span className="hamburger-bar" />
            </button>
          </div>
        </div>

        {/* Mobile navigation drawer */}
        <nav
          id="mobile-menu"
          className={`mobile-nav${menuOpen ? ' mobile-nav--open' : ''}`}
          aria-label="Mobile navigation"
          aria-hidden={!menuOpen}
        >
          <ul className="mobile-nav-list">
            <li><NavLink to="/" end onClick={() => setMenuOpen(false)}>Proposals</NavLink></li>
            <li><NavLink to="/leaderboard" onClick={() => setMenuOpen(false)}>Leaderboard</NavLink></li>
            <li><NavLink to="/dashboard" onClick={() => setMenuOpen(false)}>Dashboard</NavLink></li>
            <li><NavLink to="/history" onClick={() => setMenuOpen(false)}>Vote History</NavLink></li>
            <li><NavLink to="/calendar" onClick={() => setMenuOpen(false)}>Calendar</NavLink></li>
            <li><NavLink to="/profile" onClick={() => setMenuOpen(false)}>Profile</NavLink></li>
          </ul>
        </nav>
      </div>
    </header>
  );
}
