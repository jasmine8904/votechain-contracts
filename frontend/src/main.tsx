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

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './i18n';
import './index.css';
import './responsive.css'; // issue #12 — mobile-responsive layout
import './skeleton.css';   // issue #13 — skeleton loading states

if (import.meta.env.DEV) {
  await import('@axe-core/react').then(({ default: axe }) => {
    axe(React, ReactDOM, 1000);
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* issue #10 — both contexts available application-wide */}
    <WalletProvider>
      <ProposalProvider>
        <App />
      </ProposalProvider>
    </WalletProvider>
  </React.StrictMode>
);

// issue #696 — register the PWA service worker in production builds only so the
// app shell is cached for offline use and the app becomes installable on mobile.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch((error) => {
        // Registration failures should never break the app.
        console.error('Service worker registration failed:', error);
      });
  });
}