# Penetration Test Plan — Public REST API

**Issue:** #655
**Status:** Draft
**Owner:** Security Team
**Last updated:** 2025-01-01

## 1. Purpose

This document defines the penetration testing program for the public REST API. It establishes:

- The scope of each engagement (what is tested and what is explicitly out of scope)
- The tooling used for automated and manual testing
- The schedule (a pre-mainnet engagement plus a recurring cadence)
- The process for tracking findings as GitHub issues with owners and severity labels

The goal is to validate that the API's security controls — authentication, rate limiting, input handling, outbound request handling, and cross-origin policy — hold up against realistic attacker behavior, and that any gaps are tracked and remediated.

## 2. Scope

### 2.1 In scope

| Area | What is tested | Example test cases |
| --- | --- | --- |
| **Authentication & authorization** | API key / token issuance, validation, expiry, revocation; session handling; object- and function-level authorization | Missing/expired/revoked credentials rejected; tokens cannot be forged or replayed across tenants; IDOR on resource IDs; privilege escalation via role or scope manipulation; enumeration of valid keys/accounts |
| **Rate limiting & abuse controls** | Per-key, per-IP, and per-endpoint limits; burst handling; quota enforcement; lockout behavior | Limit bypass via header spoofing (`X-Forwarded-For`, `X-Real-IP`), key rotation, or distributed sources; race conditions on quota counters; behavior under concurrent bursts; whether 429 responses leak internal state |
| **Injection** | SQL/NoSQL injection, command injection, template injection, header injection, log injection, deserialization | Payloads in path params, query strings, JSON bodies, and headers; error-message leakage; blind/time-based detection; mass assignment on write endpoints |
| **SSRF** | Any endpoint that fetches or validates a user-supplied URL (webhooks, callbacks, imports, image/URL previews) | Access to `169.254.169.254` and other link-local/metadata addresses; `localhost`/`127.0.0.1` and internal RFC1918 ranges; DNS rebinding; redirect chains; non-HTTP schemes (`file://`, `gopher://`, `dict://`); IPv6 and decimal/octal IP encodings |
| **CORS** | `Access-Control-Allow-Origin`, `-Credentials`, `-Methods`, `-Headers`; preflight handling | Reflected or wildcard origin with credentials; origin allowlist bypass via subdomain, suffix, or `null` origin; misconfigured preflight caching; cross-origin reads of authenticated responses |
| **Transport & configuration** | TLS configuration, security headers, error handling, information disclosure | Weak ciphers/protocols; missing HSTS; verbose stack traces; version banners; debug endpoints exposed |

### 2.2 Out of scope

- Third-party services and infrastructure not operated by this project (cloud provider control plane, payment processor, DNS provider)
- Denial-of-service testing that exceeds the agreed traffic ceiling (see §3.3)
- Social engineering and physical security
- Client applications (web/mobile) unless they are the only path to reach an in-scope API behavior
- Production data destruction or modification; testing against production uses read-only or dedicated test accounts only

### 2.3 Environments

- **Staging:** primary target for all engagements. Mirrors production configuration, including rate-limit thresholds and CORS allowlists.
- **Production:** limited to non-destructive verification (auth checks, header/CORS inspection, low-rate rate-limit confirmation) with written approval from the API owner and a defined test window.

## 3. Rules of engagement

1. **Authorization:** Every engagement requires a signed authorization letter naming the tester(s), target hostnames, time window, and traffic ceiling.
2. **Test accounts:** Testers receive dedicated API keys with defined scopes. Keys are revoked at engagement close.
3. **Data handling:** No exfiltration of real user data. If a finding exposes data, stop, record the minimum necessary evidence (redacted), and report immediately.
4. **Traffic ceiling:** Automated scanning is capped at an agreed request rate (default: 10 req/s sustained, 50 req/s burst) to avoid impacting availability. Rate-limit testing is coordinated with on-call.
5. **Stop conditions:** Any sign of service degradation, data exposure, or unintended write to production triggers an immediate pause and notification to the Security Team.
6. **Reporting window:** Critical findings are reported within 4 hours of discovery; all other findings within 2 business days.

## 4. Tooling

| Category | Tools | Notes |
| --- | --- | --- |
| API discovery & fuzzing | `ffuf`, `kiterunner`, OpenAPI spec diffing | Driven from the published OpenAPI spec plus wordlists for undocumented routes |
| Request interception & manual testing | Burp Suite Professional, `mitmproxy` | Manual verification of auth, IDOR, and logic flaws |
| Injection | `sqlmap`, `nuclei` templates, custom payload sets | Run against staging only; time-based payloads kept short |
| SSRF | `interactsh` / out-of-band callback server, custom redirector | OOB detection for blind SSRF; internal-address blocklist checks |
| CORS | `corsy`, Burp CORS scanner, manual `curl` matrix | Verify allowlist behavior across origins, subdomains, and `null` |
| Rate limiting | `hey`, `vegeta`, custom scripts | Burst and sustained profiles; header-spoofing variants |
| TLS & headers | `testssl.sh`, `sslyze`, `nuclei` header templates | Baseline configuration checks |
| Auth/token analysis | `jwt_tool`, `hashcat` (offline, on captured test tokens only) | Verify signing, expiry, and algorithm handling |
| Dependency & secret scanning | `osv-scanner`, `gitleaks`, `trivy` | Run before each engagement to avoid rediscovering known issues |

All tools must be run from approved infrastructure. No scanning from personal devices.

## 5. Schedule

### 5.1 Pre-mainnet engagement

A full-scope engagement (all areas in §2.1) is required **before mainnet launch**:

| Milestone | Timing | Deliverable |
| --- | --- | --- |
| Scope freeze & authorization | T-6 weeks | Signed authorization, test accounts provisioned |
| Automated baseline | T-5 weeks | Scanner output triaged into issues |
| Manual testing | T-4 to T-2 weeks | Draft findings report |
| Remediation window | T-2 to T-1 weeks | Fixes merged; retest of Critical/High findings |
| Retest & sign-off | T-1 week | Final report; launch sign-off from Security Team |

Mainnet launch is blocked while any **Critical** finding is open, or any **High** finding lacks an accepted risk decision from the API owner.

### 5.2 Recurring cadence

| Cadence | Activity |
| --- | --- |
| **Quarterly** | Full-scope engagement (all areas in §2.1) against staging, performed by an external firm or an independent internal team |
| **Monthly** | Automated scan sweep (nuclei, dependency and secret scanning, TLS/header checks) with triage of new results |
| **Per release** | Targeted retest of areas touched by significant changes to auth, rate limiting, URL fetching, or CORS configuration |
| **Annually** | Review and update of this plan, scope, and tooling |

Schedule owners: Security Team maintains the calendar; API owner confirms environment availability two weeks ahead of each engagement.

## 6. Findings tracking

Every finding is filed as a GitHub issue in this repository using the **Pen Test Finding** issue template.

### 6.1 Required fields

- **Title:** `[PenTest] <area>: <short description>` (e.g. `[PenTest] SSRF: webhook URL allows metadata endpoint`)
- **Severity label:** one of `severity:critical`, `severity:high`, `severity:medium`, `severity:low`, `severity:info`
- **Area label:** one of `area:auth`, `area:rate-limit`, `area:injection`, `area:ssrf`, `area:cors`, `area:config`
- **Owner:** an assigned individual (not a team alias) responsible for remediation
- **Engagement:** link to the engagement record and report section
- **Reproduction:** steps, request/response evidence (redacted), and affected endpoint/version
- **Remediation & retest:** fix PR link and retest result before closure

### 6.2 Severity definitions and response targets

| Severity | Definition | Triage | Fix target |
| --- | --- | --- | --- |
| **Critical** | Direct compromise of accounts, keys, or data; auth bypass; remote code execution | 4 hours | Before mainnet / 72 hours |
| **High** | Significant control bypass (e.g. rate-limit bypass enabling abuse, SSRF to internal services, CORS with credentials) | 1 business day | 14 days |
| **Medium** | Limited-impact weakness or information disclosure | 3 business days | 30 days |
| **Low** | Hardening opportunity with minimal direct impact | 5 business days | 90 days |
| **Info** | Observation with no demonstrated impact | Best effort | N/A |

### 6.3 Workflow

1. Tester files the issue with severity, area, and a proposed owner.
2. Security Team confirms severity and assigns the owner within the triage target.
3. Owner posts a remediation plan on the issue; fixes land via PR referencing the issue.
4. Tester (or Security Team) retests and records the result on the issue.
5. Issue is closed only after successful retest, or after an accepted-risk decision is recorded by the API owner (for High and below).
6. Findings are summarized in the engagement report and reviewed at the next quarterly security review.

### 6.4 Metrics

Tracked per engagement and reported quarterly: findings by severity and area, mean time to triage, mean time to remediate, retest pass rate, and count of open accepted risks.

## 7. Roles and responsibilities

| Role | Responsibility |
| --- | --- |
| Security Team | Owns this plan, schedules engagements, confirms severities, tracks metrics |
| API owner | Provides environment access, accepts or rejects risk decisions, ensures remediation capacity |
| Engineering owners | Remediate assigned findings and provide fix evidence |
| Testers (internal or external) | Execute engagements per rules of engagement, file findings, perform retests |
| On-call | Coordinates traffic ceilings and stop conditions during testing windows |
</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>