# API Integration Guide

This guide is for applications that call the VoteChain API. The complete endpoint
definitions are in the [OpenAPI specification](../api/openapi.yml).

## Worked example: create a key, call proposals, handle 429

This walkthrough takes an integration from zero to a rate-limited request. It
uses the admin key-creation endpoint, then calls the public proposals endpoint
with the new key, then shows what a `429` looks like and how to recover.

### 1. Create an API key

Key creation is an administrative operation. It requires an admin JWT in the
`Authorization` header (not an API key). The raw key is returned **once** in the
response body; store it immediately.

```bash
export VC_ADMIN_JWT="your_admin_jwt"
export VC_API_BASE="https://api.votechain.dev"

curl --include --request POST "$VC_API_BASE/api/keys" \
  -H "Authorization: Bearer $VC_ADMIN_JWT" \
  -H "Content-Type: application/json" \
  --data '{
    "daoAddress": "GDAO...STELLAR_ADDRESS",
    "label": "my-integration"
  }'
```

The same request with [httpie](https://httpie.io):

```bash
http --print=HhBb POST "$VC_API_BASE/api/keys" \
  Authorization:"Bearer $VC_ADMIN_JWT" \
  daoAddress="GDAO...STELLAR_ADDRESS" \
  label="my-integration"
```

Expected response (`201 Created`):

```json
{
  "id": "key_01HZX...",
  "label": "my-integration",
  "daoAddress": "GDAO...STELLAR_ADDRESS",
  "key": "vc_live_...",
  "createdAt": "2025-01-15T12:00:00.000Z"
}
```

Copy the `key` value into a secret store or environment variable. It is not
retrievable again.

```bash
export VC_API_KEY="vc_live_..."
```

### 2. Call the proposals endpoint with the key

Send the key as a Bearer token on every request:

```bash
curl --include "$VC_API_BASE/api/proposals" \
  -H "Authorization: Bearer $VC_API_KEY"
```

```bash
http --print=HhBb GET "$VC_API_BASE/api/proposals" \
  Authorization:"Bearer $VC_API_KEY"
```

Expected response (`200 OK`) with rate-limit headers:

```http
HTTP/1.1 200 OK
Content-Type: application/json
X-RateLimit-Tier: api_key
X-RateLimit-Limit: 1000
X-RateLimit-Remaining: 999
X-RateLimit-Reset: 1736942400
```

```json
{
  "proposals": [
    {
      "id": "prop_01HZX...",
      "title": "Increase validator rewards",
      "status": "open"
    }
  ]
}
```

### 3. Trigger and handle a 429

When the per-minute window is exhausted, the API responds with `429 Too Many
Requests`. The response includes the same rate-limit headers plus a `Retry-After`
header indicating how many seconds to wait before retrying.

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
X-RateLimit-Tier: api_key
X-RateLimit-Limit: 1000
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1736942400
Retry-After: 42
```

```json
{
  "error": {
    "code": "RATE_LIMITED",
    "message": "Rate limit exceeded. Retry after the window resets.",
    "details": []
  }
}
```

To reproduce it locally, loop requests until the limit is hit:

```bash
for i in $(seq 1 1001); do
  status=$(curl -s -o /dev/null -w "%{http_code}" \
    "$VC_API_BASE/api/proposals" \
    -H "Authorization: Bearer $VC_API_KEY")
  if [ "$status" = "429" ]; then
    echo "Rate limited after $i requests"
    break
  fi
done
```

Handle `429` by waiting for `Retry-After` (or until `X-RateLimit-Reset`) and
retrying with exponential backoff and jitter. Do not retry immediately or
without a bound.

```javascript
async function callProposals(apiKey, attempt = 0) {
  const response = await fetch("https://api.votechain.dev/api/proposals", {
    headers: { Authorization: `Bearer ${apiKey}` },
  });

  if (response.status === 429) {
    if (attempt >= 5) throw new Error("RATE_LIMITED: retries exhausted");
    const retryAfter = Number(response.headers.get("Retry-After") ?? 1);
    const jitter = Math.random() * 1000;
    await new Promise((r) => setTimeout(r, retryAfter * 1000 + jitter));
    return callProposals(apiKey, attempt + 1);
  }

  if (!response.ok) {
    const body = await response.json();
    throw new Error(`${response.status} ${body.error?.code ?? "API_ERROR"}`);
  }

  return response.json();
}
```

## Request an API key

Public read endpoints can be called without a key. A verified-DAO API key raises
the request limits for an integration. Keys are provisioned by a VoteChain
administrator; there is no public self-service key endpoint.

Contact your DAO's VoteChain administrator and provide the DAO's Stellar address
and a label that identifies the integration. The administrator will create the
key and deliver its raw value securely. Store it in a secrets manager or an
environment variable. The raw key is shown only once and must not be committed to
source control or exposed in browser code.

## Send the key

Include the key as a Bearer token in the `Authorization` header on each request.
The header format is `Authorization: Bearer <api_key>`. Requests without the
header are treated as anonymous and are subject to the anonymous rate limit.
For example, list proposals with:

```bash
export VC_API_KEY="vc_your_key"

curl --include "https://api.votechain.dev/api/proposals" \
  -H "Authorization: Bearer $VC_API_KEY"
```

The JavaScript example uses a server-side environment variable. Do not put a
private API key in a client-side web application.

```javascript
const response = await fetch("https://api.votechain.dev/api/proposals", {
  headers: { Authorization: `Bearer ${process.env.VC_API_KEY}` },
});

if (!response.ok) {
  const body = await response.json();
  throw new Error(`${response.status} ${body.error?.code ?? "API_ERROR"}`);
}

const proposals = await response.json();
```

```python
import os
import requests

response = requests.get(
    "https://api.votechain.dev/api/proposals",
    headers={"Authorization": f"Bearer {os.environ['VC_API_KEY']}"},
    timeout=15,
)

if not response.ok:
    body = response.json()
    raise RuntimeError(
        f"{response.status_code} {body.get('error', {}).get('code', 'API_ERROR')}"
    )

proposals = response.json()
```

## Rate limits

Limits are applied per minute and differ by request method:

| Tier | Read requests | Write requests |
|---|---:|---:|
| Anonymous | 100 per IP | 10 per IP |
| API key | 1,000 per key | 100 per key |

Each `/api` response includes these headers:

| Header | Meaning |
|---|---|
| `X-RateLimit-Tier` | `anon` or `api_key` |
| `X-RateLimit-Limit` | Request limit for this tier and method |
| `X-RateLimit-Remaining` | Requests left in the current window |
| `X-RateLimit-Reset` | Unix timestamp when the window resets |
| `Retry-After` | Seconds to wait before retrying; sent on `429` responses |

Limits may be configured differently by the service operator. Check the headers
instead of hard-coding a limit. When a request returns `429`, pause for the
number of seconds in `Retry-After` (or until `X-RateLimit-Reset` if
`Retry-After` is absent), then retry with exponential backoff and jitter. Avoid
immediate or unbounded retries.

## Authentication and rate-limit errors

Error responses use the shape `{"error":{"code":"...","message":"...","details":[]}}`.

| HTTP | Code | What to do |
|---|---|---|
| `401` | `INVALID_API_KEY` | Check that the full key is current and correctly supplied as a Bearer token. Ask the administrator to issue a replacement if it was revoked or lost. |
| `401` | `REVOKED_KEY` | The key is revoked and cannot be restored. Ask the administrator to create a replacement and update the secret used by the integration. |
| `403` | `SUSPENDED_KEY` | Stop retrying and contact the administrator to review the key's traffic and reinstate it if appropriate. |
| `429` | `RATE_LIMITED` | Reduce request frequency, wait for `Retry-After` or `X-RateLimit-Reset`, and retry with backoff. |

## Error appendix

This appendix maps HTTP status codes and error codes to likely causes and
resolutions.

| HTTP | Code | Likely cause | Resolution |
|---|---|---|---|
| `400` | `VALIDATION_ERROR` | Malformed JSON, missing required field, or invalid parameter. | Check the request body against the OpenAPI schema and fix the reported field. |
| `401` | `INVALID_API_KEY` | Key missing, truncated, or not sent as `Authorization: Bearer <key>`. | Verify the header format and that the full key is used. |
| `401` | `REVOKED_KEY` | Key was revoked by an administrator. | Request a replacement key and update the stored secret. |
| `401` | `UNAUTHORIZED` | Admin JWT missing, expired, or invalid on an admin endpoint such as `POST /api/keys`. | Refresh the admin JWT and retry. |
| `403` | `SUSPENDED_KEY` | Key was suspended for policy or traffic reasons. | Stop retrying; contact the administrator. |
| `403` | `FORBIDDEN` | Authenticated principal lacks permission for the resource. | Confirm the key's DAO scope and the endpoint's required role. |
| `404` | `NOT_FOUND` | Resource ID does not exist or is not visible to this key. | Verify the ID and that the resource belongs to the key's DAO. |
| `409` | `CONFLICT` | Duplicate resource or state conflict (for example, a duplicate key label). | Re-read the current state and adjust the request. |
| `429` | `RATE_LIMITED` | Per-minute request limit exceeded for the tier and method. | Wait for `Retry-After` or `X-RateLimit-Reset`, then retry with backoff and jitter. |
| `500` | `INTERNAL_ERROR` | Unexpected server error. | Retry with backoff; if it persists, contact the operator with the request ID. |
| `503` | `SERVICE_UNAVAILABLE` | Dependency outage or maintenance. | Retry with backoff after the `Retry-After` interval if present. |

For key issuance, rotation, and operator-side management, see the
[API keys reference](api-keys.md). For endpoint details, see the
[OpenAPI specification](../api/openapi.yml).