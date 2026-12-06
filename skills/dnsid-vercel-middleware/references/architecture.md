# Architecture of the reference

## Where verification runs

Vercel Routing Middleware runs before the CDN cache on every request (no `matcher`), on the Node.js runtime
(`export const config = { runtime: "nodejs" }`), so the unchanged SDK can make its DNS and HTTPS lookups. Fluid
compute runs several requests in one instance; the middleware builds the verifier once per instance and reuses it. A
failed start is retried on the next request.

```
agent → <project>.vercel.app → firewall, Deployment Protection → middleware → (403 | next) → cache → API function
```

## Files

| File | Role |
|---|---|
| `middleware.js` | Entry: `createMiddleware({ config: () => configFromEnv(process.env), hosts: () => servedHosts(process.env), target: "vercel" })`, both imported from `src/config.mjs`; without `hosts`, the served-host check is gone |
| `src/routes.mjs` | The routes, one spelling each; the restricted governance ID for the internal route |
| `src/middleware.mjs` | Route and request checks, the deadline, the 403, the forwarded headers, one log line per decision |
| `src/authorize.mjs` | The SDK verifier stack and the decision: signature, identity, governance per route, lifecycle, freshness |
| `src/config.mjs` | Validation with hard caps; `vercel` and `local` targets; `configFromEnv` |
| `demo-bank/bank.mjs`, `api/*.js` | Demo Bank: one account derived per verified domain; `NOT_ENTITLED` for any other |
| `infra/vercel.mjs`, `infra/ownership.mjs` | The deploy and teardown driver for the pinned Vercel CLI; which project is ours to delete |
| `scripts/` | `deploy.sh`, `teardown.sh`, `test-local.sh`, `test-live.sh` (with `test-live.mjs` and its oracles), `lib/sign.mjs` |
| `.vercelignore` | Uploads only `middleware.js`, `api/`, `src/`, `demo-bank/` and the package files |

## The decision, in order

| # | Check | Where | Refusal |
|---|---|---|---|
| 1 | The path is exactly one route's spelling | `routeOf(rawPath(url))` | `ROUTE_NOT_ALLOWED` |
| 2 | GET or HEAD, no body, one valid `Host`, at most one signature | `verifiableRequest` | `REQUEST_UNSUPPORTED` |
| 3 | RFC 9421 signature, `created` within the signature window (300 s by default; 5 s skew), key in the signer's JWKS, identity with `trustedEntities` | `verifySignedHttpRequest` | `SIGNATURE_INVALID`, `IDENTITY_UNVERIFIED`, `GOVERNANCE_REJECTED`, `NOT_ACTIVE` |
| 4 | The signer's governance is trusted **for this route** | `isTrustedEntity` | `GOVERNANCE_REJECTED` |
| 5 | Logged lifecycle state ACTIVE | `verifyNonRevocation` | `NOT_ACTIVE`, `LIFECYCLE_UNVERIFIED` |
| 6 | Evidence at most the evidence age limit old (300 s by default), not over 5 s ahead | `evaluateLifecycle` | `EVIDENCE_STALE` |
| — | Steps 3 to 6 past 5,000 ms; anything thrown | `decideWithinDeadline` | `TIMEOUT`, `INTERNAL` |

Each decision is one JSON log line, `{"event":"dnsid.authorization","node":…,"decision":…,"code":…}` with the route,
signer, governance ID, SDK code, reason, evidence age and `elapsedMs` where known; never a header, a signature or a
key. Allowed lines go to stdout, refusals to stderr.

## Reason codes

`ROUTE_NOT_ALLOWED`, `REQUEST_UNSUPPORTED`, `SIGNATURE_INVALID`, `IDENTITY_UNVERIFIED`, `GOVERNANCE_REJECTED`,
`NOT_ACTIVE`, `LIFECYCLE_UNVERIFIED`, `EVIDENCE_STALE`, `TIMEOUT`, `INTERNAL`. The body is
`{"denied_by":"dnsid-edge","reason":"<code>"}` with `X-DNSid-Decision: deny` and `Cache-Control: no-store`. A fault the
middleware can't catch is Vercel's own 500 (`MIDDLEWARE_INVOCATION_FAILED`) or 504 (`MIDDLEWARE_INVOCATION_TIMEOUT`).

## Why one spelling per route

A trusted agent signs whatever path it chooses, so a signature can't stop it from asking for `/api/Internal` or
`/api/%69nternal`. If the middleware classified paths differently from how Vercel routes them, the restricted route
could get the ordinary policy. The reference compares the path byte for byte with the table and refuses anything else
before verification; the API re-checks that its own classification equals the middleware's `X-DNSid-Route`. Dot
segments and backslashes are resolved by URL parsing before the middleware sees the path, so they can only reach the
route they resolve to, under that route's policy.

## Caches and revocation

Kept per instance: the signature profile, the identity verifier with its record and key cache (until the record's TTL),
the managed log registry with its checkpoint store. Fetched every request: status and log evidence. Not used: Vercel
Runtime Cache (shared by every project of a Hobby team, outlives deployments, saves only cold lookups).

## Deployment

The pinned Vercel CLI, not Terraform: step by step, with the approval gates, in [deployment.md](deployment.md).
