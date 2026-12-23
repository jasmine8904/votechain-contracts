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
 * <votechain-proposals> — embeddable read-only governance widget.
 *
 * Attributes:
 *   api-url      Base URL of the VoteChain API  (required)
 *   theme        "light" | "dark"               (default: "light")
 *   locale       BCP 47 language tag, e.g. "en" | "es" (default: "en")
 *   accent       CSS color for the widget accent (default: "#4c51bf")
 *   limit        Max proposals to show           (default: 5)
 *   filter-state Proposal state to filter by     (default: "active")
 *                Pass "" to show all states.
 *   csp-nonce    Per-request CSP nonce for allowlisted inline scripts
 *                (falls back to window.__VOTECHAIN_CSP_NONCE__).
 *
 * Usage:
 *   <script src="votechain-widget.js"></script>
 *   <votechain-proposals api-url="https://api.votechain.dev" theme="dark" locale="es"
 *     accent="#e53e3e" limit="3"></votechain-proposals>
 *
 * CSP: the widget never injects inline scripts without a nonce. When the host
 * page serves a strict Content-Security-Policy (no `unsafe-inline`), pass the
 * per-request nonce via the `csp-nonce` attribute or the global
 * `window.__VOTECHAIN_CSP_NONCE__`; any allowlisted inline script the widget
 * injects will carry that nonce.
 */

interface Proposal {
  id: string | number;
  title: string;
  state: string;
  yes_votes?: number;
  no_votes?: number;
  abstain_votes?: number;
  voting_ends_at?: string;
}

const DEFAULT_ACCENT = "#4c51bf";
const DEFAULT_LOCALE = "en";

interface WidgetStrings {
  header: string;
  loading: string;
  empty: string;
  error: string;
  errorNoApi: string;
  footerPrefix: string;
  ends: string;
  states: Record<string, string>;
}

const STRINGS: Record<string, WidgetStrings> = {
  en: {
    header: "Governance Proposals",
    loading: "Loading proposals…",
    empty: "No proposals found.",
    error: "Failed to load proposals.",
    errorNoApi: "Set the <code>api-url</code> attribute.",
    footerPrefix: "Powered by",
    ends: "Ends",
    states: {
      active: "active",
      passed: "passed",
      rejected: "rejected",
      executed: "executed",
      cancelled: "cancelled",
    },
  },
  es: {
    header: "Propuestas de Gobernanza",
    loading: "Cargando propuestas…",
    empty: "No se encontraron propuestas.",
    error: "No se pudieron cargar las propuestas.",
    errorNoApi: "Establece el atributo <code>api-url</code>.",
    footerPrefix: "Con la tecnología de",
    ends: "Finaliza",
    states: {
      active: "activa",
      passed: "aprobada",
      rejected: "rechazada",
      executed: "ejecutada",
      cancelled: "cancelada",
    },
  },
};

const STYLES = `
:host {
  display: block;
  font-family: system-ui, sans-serif;
  box-sizing: border-box;
  --vc-accent: ${DEFAULT_ACCENT};
}
.vc-widget {
  border: 1px solid var(--vc-border, #e2e8f0);
  border-radius: 8px;
  overflow: hidden;
  background: var(--vc-bg, #ffffff);
  color: var(--vc-text, #1a202c);
}
.vc-widget.dark {
  --vc-bg: #1a202c;
  --vc-text: #f7fafc;
  --vc-border: #2d3748;
  --vc-card-bg: #2d3748;
  --vc-meta: #a0aec0;
  --vc-badge-bg: #4a5568;
  --vc-badge-text: #e2e8f0;
}
.vc-header {
  padding: 12px 16px;
  border-bottom: 1px solid var(--vc-border, #e2e8f0);
  font-weight: 600;
  font-size: 0.95rem;
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--vc-accent);
}
.vc-header svg {
  flex-shrink: 0;
  color: var(--vc-accent);
}
.vc-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.vc-item {
  padding: 12px 16px;
  border-bottom: 1px solid var(--vc-border, #e2e8f0);
  background: var(--vc-card-bg, transparent);
}
.vc-item:last-child {
  border-bottom: none;
}
.vc-item-title {
  font-size: 0.9rem;
  font-weight: 500;
  margin-bottom: 6px;
  line-height: 1.4;
}
.vc-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 0.78rem;
  color: var(--vc-meta, #718096);
}
.vc-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 12px;
  font-size: 0.72rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  background: var(--vc-badge-bg, #edf2f7);
  color: var(--vc-badge-text, #4a5568);
}
.vc-badge.active   { background: #c6f6d5; color: #22543d; }
.vc-badge.passed   { background: #bee3f8; color: #2a4365; }
.vc-badge.rejected { background: #fed7d7; color: #742a2a; }
.vc-badge.executed { background: #e9d8fd; color: #44337a; }
.vc-badge.cancelled{ background: #fefcbf; color: #744210; }
.dark .vc-badge.active   { background: #276749; color: #c6f6d5; }
.dark .vc-badge.passed   { background: #2a4365; color: #bee3f8; }
.dark .vc-badge.rejected { background: #742a2a; color: #fed7d7; }
.dark .vc-badge.executed { background: #44337a; color: #e9d8fd; }
.dark .vc-badge.cancelled{ background: #744210; color: #fefcbf; }
.vc-footer a {
  color: var(--vc-accent);
}
.vc-votes {
  display: flex;
  gap: 6px;
  font-size: 0.75rem;
}
.vc-vote-yes  { color: #38a169; }
.vc-vote-no   { color: #e53e3e; }
.vc-vote-abs  { color: var(--vc-meta, #718096); }
.vc-empty, .vc-error, .vc-loading {
  padding: 24px 16px;
  text-align: center;
  font-size: 0.85rem;
  color: var(--vc-meta, #718096);
}
.vc-footer {
  padding: 8px 16px;
  text-align: right;
  font-size: 0.72rem;
  color: var(--vc-meta, #718096);
  border-top: 1px solid var(--vc-border, #e2e8f0);
}
.vc-footer a {
  color: inherit;
  text-decoration: none;
}
.vc-footer a:hover {
  text-decoration: underline;
}
`;

class VotechainProposals extends HTMLElement {
  private shadow: ShadowRoot;
  private _abortController: AbortController | null = null;
  private _lastProposals: Proposal[] | null = null;

  static get observedAttributes() {
    return [
      "api-url",
      "theme",
      "locale",
      "accent",
      "limit",
      "filter-state",
      "csp-nonce",
    ];
  }

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: "open" });
  }

  connectedCallback() {
    this._applyAccent();
    this._render();
    this._fetchProposals();
  }

  disconnectedCallback() {
    this._abortController?.abort();
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null) {
    if (oldValue === newValue || !this.isConnected) return;

    if (name === "accent") {
      this._applyAccent();
      return;
    }

    if (name === "theme" || name === "locale") {
      // Presentation-only change: re-render in place without refetching.
      this._renderCurrent();
      return;
    }

    this._abortController?.abort();
    this._render();
    this._fetchProposals();
  }

  private get _apiUrl(): string {
    return (this.getAttribute("api-url") ?? "").replace(/\/$/, "");
  }

  private get _theme(): "light" | "dark" {
    return this.getAttribute("theme") === "dark" ? "dark" : "light";
  }

  private get _locale(): string {
    const raw = (this.getAttribute("locale") ?? "").trim().toLowerCase();
    if (!raw) return DEFAULT_LOCALE;
    if (STRINGS[raw]) return raw;
    const base = raw.split("-")[0];
    return STRINGS[base] ? base : DEFAULT_LOCALE;
  }

  private get _strings(): WidgetStrings {
    return STRINGS[this._locale] ?? STRINGS[DEFAULT_LOCALE];
  }

  private get _accent(): string {
    const raw = (this.getAttribute("accent") ?? "").trim();
    return raw || DEFAULT_ACCENT;
  }

  private get _limit(): number {
    const v = parseInt(this.getAttribute("limit") ?? "5", 10);
    return isNaN(v) || v < 1 ? 5 : v;
  }

  private get _filterState(): string {
    const v = this.getAttribute("filter-state");
    return v === null ? "active" : v;
  }

  /**
   * Per-request CSP nonce for allowlisted inline scripts.
   * Prefers the `csp-nonce` attribute, then the host-provided global.
   */
  private get _cspNonce(): string {
    const attr = this.getAttribute("csp-nonce");
    if (attr) return attr.trim();
    const globalNonce = (window as unknown as { __VOTECHAIN_CSP_NONCE__?: unknown })
      .__VOTECHAIN_CSP_NONCE__;
    return typeof globalNonce === "string" ? globalNonce.trim() : "";
  }

  /**
   * Injects an allowlisted inline script into the shadow root.
   * Refuses to inject when no nonce is available so the widget never
   * violates a strict CSP (no `unsafe-inline`).
   */
  private _injectInlineScript(source: string): HTMLScriptElement | null {
    const nonce = this._cspNonce;
    if (!nonce) {
      return null;
    }
    const script = document.createElement("script");
    script.nonce = nonce;
    script.setAttribute("nonce", nonce);
    script.textContent = source;
    this.shadow.appendChild(script);
    return script;
  }

  private _applyAccent() {
    this.style.setProperty("--vc-accent", this._accent);
  }

  private _renderCurrent() {
    if (this._lastProposals) {
      this._renderProposals(this._lastProposals);
    } else {
      this._render();
    }
  }

  private _render(content?: string) {
    const t = this._strings;
    const dark = this._theme === "dark" ? "dark" : "";
    const body = content ?? `<p class="vc-loading" role="status">${t.loading}</p>`;
    this.shadow.innerHTML = `
      <style>${STYLES}</style>
      <div class="vc-widget ${dark}" part="widget" lang="${this._escape(this._locale)}">
        <div class="vc-header" part="header">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true">
            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
            <circle cx="9" cy="7" r="4"/>
            <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
            <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
          </svg>
          ${this._escape(t.header)}
        </div>
        ${body}
        <div class="vc-footer" part="footer">
          ${this._escape(t.footerPrefix)} <a href="https://github.com/veracindarella/votechain-contracts"
            target="_blank" rel="noopener noreferrer">VoteChain</a>
        </div>
      </div>
    `;
    // Allowlisted inline script, injected only with a valid per-request nonce.
    this._injectInlineScript(
      "window.dispatchEvent(new CustomEvent('votechain-widget:rendered'));"
    );
  }

  private async _fetchProposals() {
    const apiUrl = this._apiUrl;
    if (!apiUrl) {
      this._lastProposals = null;
      this._render(`<p class="vc-error" role="alert">${this._strings.errorNoApi}</p>`);
      return;
    }

    this._abortController = new AbortController();

    let url = `${apiUrl}/api/proposals?limit=${this._limit}`;
    if (this._filterState) {
      url += `&state=${encodeURIComponent(this._filterState)}`;
    }

    try {
      const res = await fetch(url, {
        signal: this._abortController.signal,
        headers: { Accept: "application/json" },
      });

      if (!res.ok) {
        throw new Error(`API returned ${res.status}`);
      }

      const data = await res.json();
      const proposals: Proposal[] = Array.isArray(data)
        ? data
        : Array.isArray(data?.proposals)
        ? data.proposals
        : [];

      this._lastProposals = proposals;
      this._renderProposals(proposals);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") return;
      this._lastProposals = null;
      this._render(`<p class="vc-error" role="alert">${this._strings.error}</p>`);
    }
  }

  private _renderProposals(proposals: Proposal[]) {
    const t = this._strings;
    if (proposals.length === 0) {
      this._render(`<p class="vc-empty">${this._escape(t.empty)}</p>`);
      return;
    }

    const items = proposals
      .slice(0, this._limit)
      .map((p) => {
        const state = (p.state ?? "").toLowerCase();
        const badgeClass = ["active", "passed", "rejected", "executed", "cancelled"].includes(state)
          ? state
          : "";
        const stateLabel = t.states[state] ?? p.state ?? "unknown";

        const votes =
          p.yes_votes !== undefined
            ? `<span class="vc-votes">
                <span class="vc-vote-yes">✓ ${p.yes_votes}</span>
                <span class="vc-vote-no">✗ ${p.no_votes ?? 0}</span>
                <span class="vc-vote-abs">~ ${p.abstain_votes ?? 0}</span>
               </span>`
            : "";

        const ends = p.voting_ends_at
          ? `<span>${this._escape(t.ends)} ${new Date(p.voting_ends_at).toLocaleDateString(this._locale)}</span>`
          : "";

        return `
          <li class="vc-item" part="proposal-item">
            <div class="vc-item-title">${this._escape(String(p.title ?? "Untitled"))}</div>
            <div class="vc-meta">
              <span class="vc-badge ${badgeClass}">${this._escape(stateLabel)}</span>
              ${votes}
              ${ends}
            </div>
          </li>`;
      })
      .join("");

    this._render(`<ul class="vc-list" aria-label="${this._escape(t.header)}">${items}</ul>`);
  }

  private _escape(str: string): string {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
}

customElements.define("votechain-proposals", VotechainProposals);
