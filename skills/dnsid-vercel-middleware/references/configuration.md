# Configuration reference (integration 0.1.0)

A deployment reads **one required input**, the environment variable `DNSID_TRUSTED_GOVERNANCE`, and five optional
settings. `scripts/deploy.sh` validates them as the middleware will, stops before anything is created if any is
invalid, and passes each one set to the new project (`vercel deploy --env`). `configFromEnv()` in `src/config.mjs`
maps them; the middleware validates once per instance (`validateConfig(…, { target: "vercel" })`), and an invalid
configuration refuses every request `INTERNAL`, never allows. See the recipe's `src/config.mjs` and `docs/security-model.md` for full validation behavior.

## The inputs

| Variable | Required | Default | Format | Maps to |
|---|---|---|---|---|
| `DNSID_TRUSTED_GOVERNANCE` | yes | none in the middleware: absent or empty, every request is refused `INTERNAL`. `deploy.sh` sets `dnsid-sandbox.io` (the Partner Preview Portal's sandbox governance) only when the variable is **unset**, and says so before anything else; set but empty, it stops. | governance IDs, comma-separated; spaces around commas ignored | `trustedEntities[].governanceId`: exact match on the signer's `gi` (lower-cased, trailing dot ignored) |
| `DNSID_ENTITY_KEY_PINS` | no | none | `<governanceId>=<thumbprint>` pairs, comma-separated; repeat a governance ID for several pins; each governance ID must be in `DNSID_TRUSTED_GOVERNANCE` | `trustedEntities[].entityKeyThumbprints` |
| `DNSID_SIGNATURE_MAX_AGE_SECONDS` | no | 300 | integer 1–300 | `signature.maxAgeSeconds` |
| `DNSID_MAX_EVIDENCE_AGE_MS` | no | 300000 | integer 1000–300000 | `lifecycle.maxEvidenceAgeMs` |
| `DNSID_DNSSEC_MODE` | no | `auto` | `auto`, `validated`, `required` | `dnssecMode` |
| `DNSID_ALLOWED_HOSTS` | no | the deployment's own addresses, Vercel's `VERCEL_URL` and `VERCEL_PROJECT_PRODUCTION_URL` | host names (FQDNs, no port), comma-separated | not in the configuration: `servedHosts()`, which the deployed entry (`middleware.js`) gives the middleware; any other `Host` is refused 403 `REQUEST_UNSUPPORTED` before verification, and with no host known, every request |

An empty optional variable counts as unset. Nothing else is read from the environment in a deployment but Vercel's two
addresses, and a `DNSID_`
variable the recipe doesn't know stops `deploy.sh` and its check (`node infra/vercel.mjs check`, which prints each
setting with `(set)` or `(default)`). They are fixed when the deployment is made: changing one is `deploy.sh --update`
(the others kept) or a teardown and a new deployment (`references/deployment.md`). The values below are fixed.

## What the middleware runs with

| Setting | Value in a deployment | Cap or allowed values | Notes |
|---|---|---|---|
| `trustedEntities[].governanceId` | each ID from `DNSID_TRUSTED_GOVERNANCE` | FQDN, ≥ 1, no duplicates | Used for `/api/accounts` and `/api/accounts/<id>`. There is no allow-any-ACTIVE-identity mode. |
| `trustedEntities[].entityKeyThumbprints` | from `DNSID_ENTITY_KEY_PINS`, else not set | 43-char base64url RFC 7638 | Pins on the organization's current entity (record-signing) key. Must be updated at each entity-key rotation (a redeploy); pin only if the user can follow rotations. |
| `profileDomain` | `verifier.dnsid-vercel-middleware.vercel.app` | FQDN | Names the verify-only signature profile. **Not a trust input.** |
| `logTrust` | `"dnsid-managed"` | `"dnsid-managed"`; `{ policyText }` only for the `local` target | The SDK's DNSid-managed log catalog. |
| `dnssecMode` | `DNSID_DNSSEC_MODE`, else `auto` | `auto` / `validated` / `required` | The SDK's resolvers report every answer's DNSSEC as UNKNOWN: `auto` accepts it; `validated` and `required` refuse **every agent**, the sandbox organization's too (403 `IDENTITY_UNVERIFIED`, `DNSSECFailed`; read in the SDK 0.37.0 code and unit-tested, not run on a deployment). |
| `signature.maxAgeSeconds` | `DNSID_SIGNATURE_MAX_AGE_SECONDS`, else 300 | 1–300 | RFC 9421 `created` window. |
| `signature.clockSkewSeconds` | 5 | 0–30 | |
| `lifecycle.maxEvidenceAgeMs` | `DNSID_MAX_EVIDENCE_AGE_MS`, else 300000 | 1000–300000 | Maximum age of the lifecycle evidence's freshness time. |
| `lifecycle.checkpointMaxAgeMs` | 300000 | 1000–300000 | Custom (local) log policy only. |
| `requestTimeoutMs` | 5000 | 500–10000 | The middleware's deadline for one whole verification (403 `TIMEOUT` past it). |
| `transport` | not set | `local` target only | `dnsServer`, `caBundlePath`, `privateAddressHosts` for DNSid Local. |

The internal route, `/api/internal`, ignores `DNSID_TRUSTED_GOVERNANCE`: it trusts only `RESTRICTED_GOVERNANCE`
(`restricted.dnsid-edge.invalid` in `src/routes.mjs`), a reserved name nobody can register, so it shows a trusted agent
refused by policy.

## Rules the validator enforces

- Unknown settings are errors; values outside the caps are errors. Don't raise the caps.
- `.example`, `.invalid`, `.localhost`, `.test` and `.local` governance IDs are refused for the `vercel` target;
  `.test` and `.local` are accepted only for the `local` target (DNSid Local fixtures).
- A custom log policy and `transport` are refused for the `vercel` target.
- A pin must be `<governanceId>=<thumbprint>` with the governance ID in the trust list; numbers must be decimal
  integers within the caps.

## Asking the user for values

1. The governance IDs to trust: the accountable organizations' domains, as published in their agents' `_dnsid`
   records (`gi=`). Read one off with `scripts/inspect-identity.mjs <agent-domain>` (SKILL.md step 2). Never guess.
2. Whether `dnsid-sandbox.io` should be in the list: it lets a Partner Preview Portal agent work out of the box, and
   trusts every sandbox agent, so drop it once the user's own governance is listed.
3. Only if the user asks: entity-key pins (a pin is `<gi>=<thumbprint>`; `scripts/inspect-identity.mjs` prints exactly
   that for an agent), a shorter signature window, stricter freshness, or a
   DNSSEC mode (other than `auto`, it refuses every agent: SKILL.md step 3). Never raise a cap.
4. Which routes the API serves, and which governance each trusts (`src/routes.mjs`, `createAuthorizer` in
   `src/authorize.mjs`). The reference's routes are Demo Bank's; the user's are a code change.
