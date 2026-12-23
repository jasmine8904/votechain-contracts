# Embeddable Governance Widget

The VoteChain governance widget (`<votechain-proposals>`) is a zero-dependency Web Component
that lets any DAO website display live proposal data without building a frontend from scratch
and without requiring a wallet connection.

## Quick start

Build and host the widget bundle on a static HTTPS origin you control, then add
one script tag and one custom element to your HTML. The `votechain-widget`
package is not currently published to npm, so a jsDelivr URL will not work yet.

### Copy-paste embed snippet

Paste this into the `<body>` of any page. Replace the `src` URL with the
location of your hosted build and `api-url` with your VoteChain API origin:

```html
<votechain-proposals
  api-url="https://api.votechain.dev"
  theme="light"
  limit="5"
  filter-state="active">
</votechain-proposals>

<!-- Replace this URL with the location of your hosted build. -->
<script src="https://static.example.org/votechain-widget.iife.js" defer></script>
```

That is all that is required — no build step, framework, or wallet connection.
The script registers the `<votechain-proposals>` custom element, and the element
fetches proposals from `{api-url}/api/proposals` once it is connected.

### Full page example

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>My DAO — Governance</title>
</head>
<body>

  <votechain-proposals
    api-url="https://api.votechain.dev"
    theme="light"
    limit="5"
    filter-state="active">
  </votechain-proposals>

  <!-- Replace this URL with the location of your hosted build. -->
  <script src="https://static.example.org/votechain-widget.iife.js" defer></script>

</body>
</html>
```

## Attributes

| Attribute      | Type                | Required | Default   | Description |
|----------------|---------------------|----------|-----------|-------------|
| `api-url`      | string (URL)        | Yes      | —         | Base URL of the VoteChain API. The widget requests `GET {api-url}/api/proposals`. Must be an absolute `https://` URL in production. |
| `theme`        | `light` \| `dark`   | No       | `light`   | Widget colour scheme. Any other value falls back to `light`. |
| `locale`       | string (BCP 47)     | No       | `en`      | Language used for widget labels and date formatting (for example `en`, `en-US`, `es`, `fr`, `de`, `ja`). |
| `accent`       | string (CSS colour) | No       | `#4f46e5` | Accent colour used for buttons, links, and highlights. Accepts any valid CSS colour (`#rrggbb`, `rgb()`, `hsl()`, named colours). |
| `limit`        | number              | No       | `5`       | Maximum number of proposals to display. |
| `filter-state` | string              | No       | `active`  | Filter by proposal state: `active`, `passed`, `rejected`, `executed`, or `cancelled`. Pass `""` (empty string) to show all states. |

All attributes are optional except `api-url`. With no configuration the widget
renders in the light theme, in English, with the default accent colour.

Changing an observed attribute after the element is connected causes the widget
to update without a page reload. Changing `filter-state` or `limit` rerenders
and fetches proposals again; changing `theme`, `locale`, or `accent` restyles
and re-renders the existing data. For example:

```javascript
const widget = document.querySelector("votechain-proposals");
widget.setAttribute("filter-state", "passed");
widget.setAttribute("limit", "3");
widget.setAttribute("theme", "dark");
widget.setAttribute("locale", "es");
widget.setAttribute("accent", "#0ea5e9");
```

## Examples

### Dark theme, 3 proposals, all states

```html
<votechain-proposals
  api-url="https://api.votechain.dev"
  theme="dark"
  limit="3"
  filter-state="">
</votechain-proposals>
```

### Self-hosted API

```html
<votechain-proposals
  api-url="https://governance.mydao.xyz"
  theme="light"
  limit="10"
  filter-state="active">
</votechain-proposals>
```

### Custom accent colour and locale

Match your site's branding and language without any JavaScript:

```html
<votechain-proposals
  api-url="https://api.votechain.dev"
  theme="dark"
  locale="fr"
  accent="#e11d48"
  limit="5"
  filter-state="active">
</votechain-proposals>
```

The same can be done at runtime, for example when a visitor switches the host
site's theme or language:

```javascript
const widget = document.querySelector("votechain-proposals");
widget.setAttribute("theme", "light");
widget.setAttribute("locale", "de");
widget.setAttribute("accent", "rgb(16, 185, 129)");
```

## CSS custom properties

You can further style the widget using CSS custom properties on the host element:

```css
votechain-proposals {
  --vc-bg: #f8f9fa;
  --vc-text: #212529;
  --vc-border: #dee2e6;
  --vc-card-bg: #ffffff;
  --vc-meta: #6c757d;
  --vc-badge-bg: #e9ecef;
  --vc-badge-text: #495057;
}
```

## Events and callbacks

The current widget does not dispatch custom DOM events and has no callback
attributes or JavaScript callback API. Loading, empty, and error states are
rendered inside the component. Do not rely on `onload`, `onerror`, or custom
event names; callback support requires a widget implementation change.

## Content Security Policy (CSP)

If your page sends a `Content-Security-Policy` header or `<meta>` tag, allow
the two origins the widget touches. A minimal policy for a page embedding the
widget looks like this:

```text
Content-Security-Policy:
  default-src 'self';
  script-src 'self' https://static.example.org;
  connect-src 'self' https://api.votechain.dev;
  style-src 'self' 'unsafe-inline';
  img-src 'self' data:;
```

| Directive     | What to allow | Why |
|---------------|---------------|-----|
| `script-src`  | The origin hosting `votechain-widget.iife.js` (for example `https://static.example.org`) | The bundle is loaded with a classic `<script src>` tag. If you host the bundle on the same origin as the page, `'self'` is enough. |
| `connect-src` | The `api-url` origin (for example `https://api.votechain.dev`) | The widget calls `fetch("{api-url}/api/proposals")`. Without this, the request is blocked by CSP before CORS is even considered. |
| `style-src`   | `'self'` plus `'unsafe-inline'`, or a `'nonce-…'`/`'sha256-…'` hash if you prefer | The widget renders its styles inside a Shadow DOM `<style>` element. Shadow DOM styles are still subject to the *document's* `style-src`; `'unsafe-inline'` is the simplest option. A nonce or hash works only if you can inject it into the widget's style element, which the current build does not support, so `'unsafe-inline'` is the practical choice. |
| `img-src`     | `'self'` and `data:` (add your avatar/logo origin if you render images alongside the widget) | The widget itself does not load remote images, but `data:` covers inline icons and avoids breaking your own page assets. |
| `frame-src`   | Not required | The widget is a custom element, not an `<iframe>`. Do not add the API origin to `frame-src`. |

Notes and exceptions:

- **No `unsafe-eval` needed.** The bundle does not use `eval` or `new Function`.
- **No `worker-src` needed.** The widget does not spawn Web Workers.
- **`script-src` and `connect-src` are independent.** Allowing the bundle origin
  does not allow the API origin, and vice versa; both directives are required
  when the two origins differ.
- **Subresource Integrity.** If you pin the bundle, add an `integrity` attribute
  to the `<script>` tag; the `script-src` origin entry is still required.
- **CSP does not replace CORS.** `connect-src` lets the browser *attempt* the
  request; the API must still allow your page's origin via `ALLOWED_ORIGINS`
  (see the next section).
- **COOP/COEP are unaffected.** The API's `Cross-Origin-Opener-Policy` and
  `Cross-Origin-Embedder-Policy` headers do not interact with your page's CSP,
  and you do not need to add `crossorigin` or `credentialless` attributes to the
  script tag. See "Cross-origin isolation headers" below.

## Cross-origin requests (CORS)

The widget fetches `GET {api-url}/api/proposals` from the visitor's browser. If
the page and API have different origins, the API operator must include the
page's exact origin in the backend `ALLOWED_ORIGINS` environment variable. For
example:

```text
ALLOWED_ORIGINS=https://dao.example.org,https://www.dao.example.org
```

An origin includes the scheme, hostname, and non-default port, but no path or
trailing slash. The default backend configuration allows only
`http://localhost:5173`; production origins must be configured explicitly. The
widget sends a read-only request without credentials or an API key. Serve both
the page and API over HTTPS in production to avoid mixed-content blocking.

CORS and CSP are complementary: `connect-src` in your CSP decides whether the
browser may contact the API origin at all, and `ALLOWED_ORIGINS` on the API
decides whether that origin is accepted. Both must permit the request.

## Cross-origin isolation headers

The API also sends `Cross-Origin-Opener-Policy: same-origin`,
`Cross-Origin-Embedder-Policy: require-corp`, and a restrictive
`Permissions-Policy` (see `backend/src/middleware/securityHeaders.ts`). These do
not affect the widget: it is a Web Component, not an `<iframe>`, and it only
performs a CORS-mode `fetch`. COOP/COEP are enforced on the embedding
*document* rather than on a JSON response consumed by `fetch`, and
`Cross-Origin-Resource-Policy` is only evaluated for `no-cors` requests.
Host pages therefore do not need to change anything, and a host page that
itself sets `Cross-Origin-Embedder-Policy: require-corp` still loads the widget
because the CORS response satisfies its embedder policy check.

The one unsupported case is embedding or navigating to an API URL as a
document (for example `<iframe src="{api-url}/...">`): `require-corp` applies
there, but the API only returns JSON, so no document is meant to be embedded.

## Content Security Policy

The widget is a Web Component loaded with a `<script>` tag, not an `<iframe>`,
so the host page's own Content Security Policy governs it. To embed the widget,
the host page's CSP must allow:

- the origin that serves `votechain-widget.iife.js` in `script-src`
- the API origin given in `api-url` in `connect-src` (the widget fetches
  `GET {api-url}/api/proposals` in CORS mode)

For example, a host page embedding the widget from `https://static.example.org`
and reading from `https://api.votechain.dev` would use:

```text
Content-Security-Policy: default-src 'self'; script-src 'self' https://static.example.org; connect-src 'self' https://api.votechain.dev
```

This is the documented exception to the VoteChain CSP defined in
[SEC-012](../security/SEC-012-content-security-policy.md): the API's
`frame-ancestors 'none'` directive and its `Cross-Origin-Opener-Policy` /
`Cross-Origin-Embedder-Policy` headers do not affect the widget, because the
widget is not framed and only performs a CORS-mode `fetch` (see
[Cross-origin isolation headers](#cross-origin-isolation-headers)). The one
unsupported case remains embedding or navigating to an API URL as a document
(for example `<iframe src="{api-url}/...">`), which `frame-ancestors 'none'`
and `require-corp` block by design.

The exception is covered by an automated test in the backend security header
suite (`backend/src/middleware/securityHeaders.test.ts`), which asserts the
SEC-012 CSP directives and the `frame-ancestors 'none'` / COOP / COEP values
that the widget relies on.

## Browser compatibility
=======

The widget relies on Custom Elements v1, Shadow DOM v1, `fetch`,
`AbortController`, and CSS custom properties. These are conservative minimum
compatibility targets based on those platform APIs; this is not a claim that the
widget has been manually tested on every listed browser version.

| Browser | Compatibility target |
|---|---|
| Chrome / Chromium | 67 and later |
| Firefox | 63 and later |
| Safari on macOS | 13 and later |
| Safari on iOS | 13.4 and later |
| Microsoft Edge | 79 and later |
| Internet Explorer | Not supported |

## Building from source

The widget lives in `frontend/widget/` and is built with Vite:

```bash
cd frontend/widget
npm install
npm run build
# Output: frontend/widget/dist/votechain-widget.iife.js
```

The `iife` format produces a single self-contained JS file suitable for CDN distribution.

## No wallet required

The widget makes only read-only `GET` requests to the public API. No wallet connection,
no signing, no private keys needed.

## Demo status

The [HTML example](widget-example.html) is source code, not a hosted live demo.
The widget bundle is not published to npm, and this repository does not currently
provide a hosted demo URL. Publishing one requires a maintainer-controlled
GitHub Pages or CodeSandbox deployment and an API CORS allowlist entry for its
origin. Until then, build and serve the example locally as described above.
