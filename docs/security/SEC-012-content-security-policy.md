# SEC-012: Content Security Policy (CSP)

| Field | Value |
|---|---|
| Record type | Security control |
| Date | Not recorded |
| Status | Implemented |
| Severity | Not assessed; priority is high |
| Affected components | `frontend/` |
| Reporter / reviewer | Not recorded |

Format: [SEC template](SEC-TEMPLATE.md).

---

## Overview

Without a CSP, an XSS bug (e.g. in a rendered proposal title or description) could inject
script and drain a connected wallet. The frontend now ships a strict CSP with **no
`'unsafe-inline'` and no `'unsafe-eval'`**.

The embeddable widget requires a small number of inline scripts (bootstrap and
configuration hand-off). Rather than weakening the policy with `'unsafe-inline'`, the
widget uses a **per-request CSP nonce**: every response that serves the widget host page
gets a fresh, unguessable nonce, and only inline `<script>` elements carrying that nonce
are allowed to execute.

## Policy

```
default-src 'self';
script-src 'self' 'nonce-<per-request-nonce>';
style-src 'self';
img-src 'self' data:;
connect-src 'self' <API_URL> https://horizon-testnet.stellar.org https://soroban-testnet.stellar.org;
object-src 'none';
base-uri 'self';
form-action 'self';
frame-ancestors 'none';
upgrade-insecure-requests;
report-uri /csp-report;
report-to csp-endpoint
```

`'unsafe-inline'` is **not** present in any directive. `script-src` allows same-origin
external scripts (`'self'`) plus inline scripts that carry the exact nonce for that
response. Note that when a nonce is present in `script-src`, browsers ignore
`'unsafe-inline'` anyway — so the nonce is the only mechanism that permits the widget's
inline bootstrap.

## Nonce generation and delivery

| Step | Detail |
|------|--------|
| Generation | A cryptographically random nonce (≥ 128 bits, base64-encoded, e.g. from `crypto.randomBytes(16).toString('base64')`) is generated **per request** by the server / edge that renders the widget host page. Nonces are never reused across requests and never cached. |
| Header | The same value is written into the `Content-Security-Policy` response header as `script-src 'self' 'nonce-<value>'`. |
| Host page | The widget host page template receives the nonce as a server-side variable and stamps it onto each allowlisted inline `<script nonce="<value>">`. Only the widget's own bootstrap inline scripts are allowlisted; no user-controlled content is ever placed inside a nonced script. |
| Embedding | When the widget is embedded via `<iframe>`, the nonce applies to the widget document's own response; the parent page's CSP is independent. The widget does not read or forward the parent's nonce. |
| Meta tag | The `<meta http-equiv="Content-Security-Policy">` fallback in `index.html` cannot carry a per-request nonce (it is static), so it omits `script-src` nonce enforcement and relies on the authoritative header. The header is the source of truth. |

Because the nonce changes on every response, an attacker who injects markup cannot
predict or reuse a valid nonce, and any injected `<script>` without the current nonce is
blocked.

## Where it is set

| Location | Purpose |
|----------|---------|
| `frontend/deploy/nginx.conf` | **Authoritative** response header for the frontend, incl. `frame-ancestors` and violation reporting (`report-uri /csp-report`, `report-to csp-endpoint`); injects the per-request nonce into `script-src` |
| `backend/src/app.ts` (helmet) | API response header, mirroring the same policy directives and violation reporting (`report-uri /csp-report`, `report-to csp-endpoint`) |
| Widget host page renderer | Generates the per-request nonce and stamps it on allowlisted inline `<script>` tags |
| `frontend/index.html` `<meta http-equiv>` | Defence in depth for hosts that cannot set headers (meta CSP cannot use `report-uri`/`frame-ancestors` or a per-request nonce) |

Both the Nginx header and the helmet configuration must stay in sync with the policy block
above; the automated tests described under **Verification** fail if either drifts.

For mainnet, replace the testnet Horizon/Soroban RPC origins and `API_URL` with the
production endpoints.

## Widget embed exception

The embeddable widget (`<votechain-proposals>`) is a **Web Component** loaded by the host
page via a `<script>` tag. It fetches proposal data from the API with a CORS request; it is
**not** rendered inside an `<iframe>`. Consequently:

- `frame-ancestors 'none'` does not block the widget — it only restricts framing of the
  frontend document itself.
- `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` (COOP/COEP) do not block the
  widget either, because no cross-origin browsing context is created.

Host pages that embed the widget must relax their own CSP to allow:

- the widget script origin in `script-src` (e.g. the frontend origin serving the widget
  bundle), and
- the API origin in `connect-src` (so the widget's CORS fetch succeeds).

No exception is required in the frontend or API CSP itself; the widget's own requests are
same-origin or explicitly listed in `connect-src`.

## Changes required for compliance

- The inline theme-initialisation `<script>` in `index.html` was moved to
  `frontend/public/theme-init.js`.
- The inline `style="…"` attribute on the retry button was replaced by the `.retry-btn` class.
- React `style={{…}}` props are applied via the CSSOM and are **not** blocked by `style-src 'self'`.
- The widget's remaining allowlisted inline scripts now carry the per-request `nonce`
  attribute; `'unsafe-inline'` has been removed from `script-src`.

## Violation reporting

Browsers POST violation reports to `/csp-report`, which Nginx proxies to the backend.
Reports should be logged and alerted on; a spike indicates either a regression or an
attempted injection.

## Testing

1. `npm run build && npx vite preview` behind the Nginx config (or `docker compose up`).
2. Open DevTools → Console: there must be **no** `Refused to …` CSP errors during normal use
   (load proposals, connect Freighter, vote).
3. Confirm the widget loads and functions under the strict nonce-based CSP: inspect the
   response header for `script-src 'self' 'nonce-…'` and verify the widget's inline
   bootstrap `<script>` carries the matching `nonce` attribute. This is asserted by an
   automated test that serves the widget with the strict CSP and checks it initialises
   without CSP violations.
4. Inject a test payload (e.g. `<img src=x onerror=alert(1)>`) into a proposal description on a
   local network — it must be blocked and a report sent to `/csp-report`.
5. Validate the header with https://csp-evaluator.withgoogle.com/ — no high-severity findings.

### Verification

Automated tests assert the deployed configuration matches this policy:

- **Header assertions** — tests parse `frontend/deploy/nginx.conf` and the helmet options in
  `backend/src/app.ts` and check that every directive in the policy block above is present,
  that `'unsafe-inline'` and `'unsafe-eval'` are absent, and that `frame-ancestors 'none'`,
  `object-src 'none'`, `base-uri 'self'` and `form-action 'self'` are set.
- **Reporting wiring** — tests assert that both configurations include
  `report-uri /csp-report` and `report-to csp-endpoint`, and that `/csp-report` is proxied to
  the backend endpoint that accepts violation reports.
- **Widget embed** — tests assert the widget is loaded as a script (not an iframe) and that
  the documented host-page CSP requirements (`script-src` for the widget origin,
  `connect-src` for the API origin) are reflected in the embed documentation and examples.
