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

import { defineConfig } from "vite";
import { resolve } from "path";

export default defineConfig({
  build: {
    lib: {
      entry: resolve(__dirname, "src/votechain-widget.ts"),
      name: "VotechainWidget",
      fileName: "votechain-widget",
      formats: ["iife"],
    },
    outDir: "dist",
    emptyOutDir: true,
    minify: "esbuild",
    // The widget must work under a strict nonce-based CSP (no 'unsafe-inline').
    // The IIFE bundle is loaded as an external script, so no inline script
    // execution is required. Disable Vite's module preload polyfill and
    // inline-script injection so the build never emits inline <script> tags.
    modulePreload: false,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        // Emit a single self-contained IIFE bundle with no dynamic imports
        // that would require inline script execution or extra network loads.
        inlineDynamicImports: true,
      },
    },
  },
  // Prevent Vite from injecting inline scripts into the HTML entry (if any).
  // The widget is consumed as a library bundle, not as an HTML app.
  appType: "custom",
});