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

import React from "react";
import {
  BrowserRouter,
  Routes,
  Route,
  useLocation,
} from "react-router-dom";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { NavHeader } from "./components/NavHeader";
import { useTranslation } from "react-i18next";
import { useTransactionStatus } from "./hooks/useTransactionStatus";
import { TransactionToast } from "./components/TransactionToast";
import { useWallet } from "./hooks/useWallet";
import { useContractAdmin } from "./hooks/useContractAdmin";
import { NotificationProvider } from "./context/NotificationContext";
import { OnboardingTour } from "./components/OnboardingTour";

/**
 * Page components — consumed lazily to keep the initial bundle small.
 */
const ProposalList     = React.lazy(() => import('./pages/ProposalList'));
const ProposalDetail   = React.lazy(() => import('./pages/ProposalDetail'));
const VotingPanel      = React.lazy(() => import('./pages/VotingPanel'));
const VoteHistory      = React.lazy(() => import('./pages/VoteHistory'));
const GovernanceDashboard = React.lazy(() =>
  import('./pages/GovernanceDashboard').then((m) => ({ default: m.GovernanceDashboard ?? m.default }))
);
const Simulate = React.lazy(() => import('./pages/Simulate'));
const CreateProposal = React.lazy(() => import('./pages/CreateProposal'));
const Leaderboard = React.lazy(() => import('./pages/Leaderboard'));
const AdminDashboard = React.lazy(() => import('./pages/AdminDashboard'));
const GovernanceCalendar = React.lazy(() =>
  import('./pages/GovernanceCalendar').then((m) => ({ default: m.GovernanceCalendar ?? m.default }))
);
const NotFound = React.lazy(() => import('./pages/NotFound'));

/**
 * Issue #696 — PWA install prompt.
 * Listens for `beforeinstallprompt`, exposes an accessible "Install app" button
 * that triggers the native prompt, and hides itself once the app is installed.
 */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function InstallPrompt() {
  const { t } = useTranslation();
  const [deferredPrompt, setDeferredPrompt] =
    React.useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = React.useState(false);

  React.useEffect(() => {
    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (installed || !deferredPrompt) return null;

  const handleInstall = async () => {
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setInstalled(true);
      }
    } finally {
      setDeferredPrompt(null);
    }
  };

  return (
    <button
      type="button"
      className="install-prompt"
      onClick={handleInstall}
      aria-label={t("pwa.install", "Install app")}
    >
      {t("pwa.install", "Install app")}
    </button>
  );
}

/**
 * Issue #696 — Offline indicator / shell.
 * Renders a clear banner when the browser reports being offline so cached
 * content remains visible with an explicit offline state.
 */
function OfflineBanner() {
  const { t } = useTranslation();
  const [online, setOnline] = React.useState(
    typeof navigator === "undefined" ? true : navigator.onLine
  );

  React.useEffect(() => {
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  if (online) return null;

  return (
    <div role="status" aria-live="polite" className="offline-banner">
      {t("pwa.offline", "You are offline — showing cached content.")}
    </div>
  );
}

/** Updates the document title on route change (issue #16 — browser history / a11y). */
function PageTitle({ title }: { title: string }) {
  React.useEffect(() => {
    document.title = `${title} | VoteChain`;
  }, [title]);
  return null;
}

function AppRoutes() {
  const { t } = useTranslation();
  const fallback = <p>{t("app.loading")}</p>;
  const { address } = useWallet();
  const { isAdmin } = useContractAdmin();

  return (
    <>
      <OfflineBanner />
      <NavHeader />
      <InstallPrompt />
      <main>
        <React.Suspense fallback={fallback}>
          <Routes>
            <Route
              path="/"
              element={
                <ErrorBoundary section="ProposalList">
                  <PageTitle title="Proposals" />
                  <ProposalList />
                </ErrorBoundary>
              }
            />
            <Route
              path="/proposals/:id"
              element={
                <ErrorBoundary section="ProposalDetail">
                  <PageTitle title="Proposal Detail" />
                  <ProposalDetail />
                </ErrorBoundary>
              }
            />
            <Route
              path="/vote/:id"
              element={
                <ErrorBoundary section="VotingPanel">
                  <PageTitle title="Cast Vote" />
                  <VotingPanel />
                </ErrorBoundary>
              }
            />
            <Route
              path="/history"
              element={
                <ErrorBoundary section="VoteHistory">
                  <PageTitle title="Vote History" />
                  <VoteHistory />
                </ErrorBoundary>
              }
            />
            {/* Issue #16 — GovernanceDashboard route */}
            <Route
              path="/dashboard"
              element={
                <ErrorBoundary section="GovernanceDashboard">
                  <PageTitle title="Dashboard" />
                  <GovernanceDashboard />
                </ErrorBoundary>
              }
            />
            {/* Issue #111 — Proposal simulation / quorum explorer */}
            <Route
              path="/simulate"
              element={
                <ErrorBoundary section="Simulate">
                  <PageTitle title="Simulate" />
                  <Simulate />
                </ErrorBoundary>
              }
            />
            {/* Issue #325 — Voter leaderboard */}
            <Route
              path="/leaderboard"
              element={
                <ErrorBoundary section="Leaderboard">
                  <PageTitle title="Leaderboard" />
                  <Leaderboard />
                </ErrorBoundary>
              }
            />
            {/* Issue #703 — Admin dashboard, gated to the contract admin wallet */}
            {address && isAdmin && (
              <Route
                path="/admin"
                element={
                  <ErrorBoundary section="AdminDashboard">
                    <PageTitle title="Admin" />
                    <AdminDashboard />
                  </ErrorBoundary>
                }
              />
            )}
            {/* Issue #797 — Governance calendar */}
            <Route
              path="/calendar"
              element={
                <ErrorBoundary section="GovernanceCalendar">
                  <PageTitle title="Governance Calendar" />
                  <GovernanceCalendar />
                </ErrorBoundary>
              }
            />
            <Route
              path="*"
              element={
                <ErrorBoundary section="NotFound">
                  <PageTitle title="Not Found" />
                  <NotFound />
                </ErrorBoundary>
              }
            />
          </Routes>
        </React.Suspense>
      </main>
      {/* Issue #695 — first-visit onboarding tour (dismissible, replayable) */}
      <OnboardingTour />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary section="App">
      <NotificationProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </NotificationProvider>
    </ErrorBoundary>
  );
}
