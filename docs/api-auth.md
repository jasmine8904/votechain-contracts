# API Authentication — Admin Endpoints

VoteChain's backend API exposes a small number of **admin-only endpoints** that can mutate server state (e.g. invalidating the Redis cache after new on-chain events). These endpoints are protected by JWT-based authentication and per-IP rate limiting.

> **New to the API?** Start with the [API Integrator Guide](./api-integrator-guide.md) for a worked end-to-end example (create an API key, call `/api/proposals`, handle `429`). This page is the reference for the authentication mechanisms themselves.

---

## Table of Contents

- [Overview](#overview)
- [Authentication Mechanisms](#authentication-mechanisms)
- [Environment Variables](#environment-variables)
- [Obtaining an Admin JWT](#obtaining-an-admin-jwt)
- [Protected Endpoints](#protected-endpoints)
- [Rate Limits](#rate-limits)
- [Rate-Limit Headers](#rate-limit-headers)
- [Error Responses](#error-responses)
- [Example curl Commands](#example-curl-commands)

---

## Overview

Admin endpoints require a **Bearer token** in the `Authorization` header:

```
Authorization: Bearer <jwt>
```

The JWT is verified using HMAC-SHA256 against the `ADMIN_JWT_SECRET` environment variable. Its payload must contain a `stellarAddress` field that matches the `ADMIN_STELLAR_ADDRESS` environment variable — this ties the API-level admin to the same address that holds privileged access on-chain.

---

## Authentication Mechanisms

Two credential types share the same `Authorization: Bearer <credential>` header. The server inspects the credential and applies the matching verification path:

| Credential | Header form | Used for | Verified against |
|------------|-------------|----------|------------------|
| **API key** | `Authorization: Bearer <api-key>` | Public read endpoints (`/api/proposals`, `/api/proposals/:id`, `/api/metrics/cache`) | Stored API-key records (see [Integrator Guide](./api-integrator-guide.md#1-create-an-api-key)) |
| **Admin JWT** | `Authorization: Bearer <jwt>` | Admin endpoints (`POST /api/proposals/invalidate`) | `ADMIN_JWT_SECRET` + `ADMIN_STELLAR_ADDRESS` |

Notes:

- Public endpoints work **without** any credential, but sending an API key raises your per-key quota and lets the server attribute requests to your integration.
- An API key is **not** accepted on admin endpoints, and an admin JWT is **not** a substitute for an API key on public endpoints.
- Never send both credentials in one request; use one `Authorization` header per call.
- API keys are opaque strings issued by the key-creation flow described in the [Integrator Guide](./api-integrator-guide.md). Treat them like passwords: store them in a secret manager, never in client-side code or version control.

---

## Environment Variables

| Variable               | Required | Default      | Description                                                              |
|------------------------|----------|--------------|--------------------------------------------------------------------------|
| `ADMIN_JWT_SECRET`     | Yes      | `changeme`   | HMAC-SHA256 secret used to sign and verify admin JWTs. Change in prod.   |
| `ADMIN_STELLAR_ADDRESS`| Yes      | _(none)_     | The Stellar address that is the on-chain admin. Must match JWT payload.  |

> **Warning:** The default secret `changeme` is for local development only. Always set a strong, randomly-generated `ADMIN_JWT_SECRET` in staging and production.

---

## Obtaining an Admin JWT

Tokens are signed offline by whoever holds `ADMIN_JWT_SECRET`. There is no login endpoint — tokens are issued out-of-band (e.g. by a deployment script or a CI secret).

### Signing with Node.js

```js
const jwt = require("jsonwebtoken");

const token = jwt.sign(
  { stellarAddress: "GABC...XYZ" },   // must match ADMIN_STELLAR_ADDRESS
  process.env.ADMIN_JWT_SECRET,
  { expiresIn: "1h" }                  // recommended: short-lived tokens
);

console.log(token);
```

### Signing with the `jsonwebtoken` CLI

```bash
npx jwt-cli sign \
  --secret "$ADMIN_JWT_SECRET" \
  --payload '{"stellarAddress":"GABC...XYZ"}' \
  --expireIn 3600
```

### Token Payload

| Field            | Type     | Description                                     |
|------------------|----------|-------------------------------------------------|
| `stellarAddress` | `string` | Stellar address of the on-chain admin           |
| `exp`            | `number` | (optional) Expiry as Unix timestamp — recommended |
| `iat`            | `number` | (optional) Issued-at timestamp                  |

---

## Protected Endpoints

| Method | Path                    | Auth Required | Description                                         |
|--------|-------------------------|:-------------:|-----------------------------------------------------|
| `POST` | `/api/proposals/invalidate` | ✅ Admin JWT | Invalidate the Redis proposal cache (by id or all)  |
| `GET`  | `/api/proposals`            | ❌ No (API key optional) | List proposals (public, cached 30 s)    |
| `GET`  | `/api/proposals/:id`        | ❌ No (API key optional) | Get a single proposal (public, cached 10 s) |
| `GET`  | `/api/metrics/cache`        | ❌ No (API key optional) | Cache hit/miss metrics (public)         |
| `GET`  | `/health`                   | ❌ No     | Liveness probe (public)                             |
| `GET`  | `/ready`                    | ❌ No     | Readiness probe (public)                            |

---

## Rate Limits

Admin endpoints enforce an **in-memory per-IP rate limit**:

| Limit       | Window     | Scope |
|-------------|------------|-------|
| 10 requests | 60 seconds | Per IP address |

The counter resets automatically after the 60-second window expires. If you exceed the limit you will receive a `429` response (see below).

Public read endpoints are rate limited per API key (when a key is supplied) or per IP address (when no key is supplied).

> **Note:** The rate limiter is in-memory and resets on server restart. For multi-instance deployments, consider replacing it with a Redis-backed rate limiter.

---

## Rate-Limit Headers

Every rate-limited response (success or `429`) carries the following headers so clients can back off proactively:

| Header                  | Example | Meaning                                                        |
|-------------------------|---------|----------------------------------------------------------------|
| `X-RateLimit-Limit`     | `10`    | Maximum requests allowed in the current window                  |
| `X-RateLimit-Remaining` | `7`     | Requests remaining in the current window                        |
| `X-RateLimit-Reset`     | `1717171200` | Unix timestamp (seconds) when the window resets            |
| `Retry-After`           | `42`    | Present on `429` only — seconds to wait before retrying         |

Recommended client behavior on `429`:

1. Read `Retry-After` (fall back to `X-RateLimit-Reset - now` if absent).
2. Sleep for that many seconds, then retry with exponential backoff and jitter.
3. Cap retries (e.g. 3 attempts) and surface the error if the cap is reached.

---

## Error Responses

All error responses share a consistent shape:

```json
{
  "error": {
    "code": "<ERROR_CODE>",
    "message": "<human-readable description>",
    "details": []
  }
}
```

| HTTP Status | `code`           | Cause                                                    |
|-------------|------------------|----------------------------------------------------------|
| `401`       | `UNAUTHORIZED`   | No `Authorization` header was provided                   |
| `401`       | `INVALID_TOKEN`  | JWT is malformed, uses the wrong secret, or has expired  |
| `403`       | `FORBIDDEN`      | JWT is valid but `stellarAddress` ≠ `ADMIN_STELLAR_ADDRESS` |
| `429`       | `RATE_LIMITED`   | More than 10 requests in the last 60 seconds from this IP (or API key) |

---

## Example curl Commands

### Invalidate the entire proposal list cache

```bash
TOKEN=$(node -e "
  const jwt = require('jsonwebtoken');
  console.log(jwt.sign(
    { stellarAddress: process.env.ADMIN_STELLAR_ADDRESS },
    process.env.ADMIN_JWT_SECRET,
    { expiresIn: '5m' }
  ));
")

curl -X POST http://localhost:3001/api/proposals/invalidate \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

Expected response:

```json
{ "ok": true, "invalidated": "list" }
```

### Invalidate a specific proposal by ID

```bash
curl -X POST http://localhost:3001/api/proposals/invalidate \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "id": "42" }'
```

Expected response:

```json
{ "ok": true, "invalidated": "42" }
```

### Missing token (401)

```bash
curl -X POST http://localhost:3001/api/proposals/invalidate \
  -H "Content-Type: application/json" \
  -d '{}'
```

```json
{
  "error": {
    "code": "UNAUTHORIZED",
    "message": "Missing Authorization header",
    "details": []
  }
}
```

### Wrong stellarAddress (403)

```bash
# Token signed with the correct secret but wrong address
BAD_TOKEN=$(node -e "
  const jwt = require('jsonwebtoken');
  console.log(jwt.sign(
    { stellarAddress: 'GNOT_THE_ADMIN' },
    process.env.ADMIN_JWT_SECRET
  ));
")

curl -X POST http://localhost:3001/api/proposals/invalidate \
  -H "Authorization: Bearer $BAD_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

```json
{
  "error": {
    "code": "FORBIDDEN",
    "message": "Caller is not the on-chain admin",
    "details": []
  }
}
```

---

### Rate limited (429)

```bash
for i in $(seq 1 12); do
  curl -s -o /dev/null -w "%{http_code}\n" \
    -X POST http://localhost:3001/api/proposals/invalidate \
    -H "Authorization: Bearer $TOKEN" \
    -H "Content-Type: application/json" \
    -d '{}'
done
```

The 11th and 12th calls return `429` with a `Retry-After` header:

```json
{
  "error": {
    "code": "RATE_LIMITED",
    "message": "Too many requests, please try again later",
    "details": []
  }
}
```

---

## Security Notes

1. **Rotate `ADMIN_JWT_SECRET` regularly.** Compromised secrets cannot be revoked short of a server restart with a new secret.
2. **Use short-lived tokens.** Set `expiresIn` to 5–60 minutes for operational use.
3. **Never commit secrets.** Use environment-variable injection (e.g. GitHub Actions secrets, Kubernetes Secrets, AWS Secrets Manager).
4. **HTTPS only in production.** JWTs transmitted over HTTP are visible in transit.
