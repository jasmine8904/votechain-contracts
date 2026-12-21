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

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // PWA assets (public/manifest.webmanifest, public/sw.js, public/icons/*)
  // are copied verbatim from `public/` into `dist/` by Vite's default
  // publicDir handling. The service worker is emitted at the site root so
  // its default scope covers the whole app.
  publicDir: 'public',
  build: {
    outDir: 'dist',
    // Ensure the service worker and manifest are emitted as-is and not
    // inlined or hashed, so they can be referenced from index.html and
    // registered from the root scope.
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        assetFileNames: (assetInfo) => {
          const name = assetInfo.name ?? '';
          if (name === 'sw.js' || name === 'manifest.webmanifest') {
            return '[name][extname]';
          }
          return 'assets/[name]-[hash][extname]';
        },
      },
    },
  },
  server: {
    port: 4173,
    // Serve the service worker with no-cache headers during development so
    // updates are picked up immediately.
    headers: {
      'Service-Worker-Allowed': '/',
    },
  },
  preview: {
    port: 4173,
    headers: {
      'Service-Worker-Allowed': '/',
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/test/**', 'src/main.tsx', 'src/vite-env.d.ts'],
    },
  },
});