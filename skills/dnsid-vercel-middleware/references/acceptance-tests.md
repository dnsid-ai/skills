# Acceptance criteria and live tests

## Acceptance criteria EDGE-01 to EDGE-10

Report evidence for each one. Don't mark a criterion verified without evidence produced or observed in the user's
deployment. "Local" is `scripts/test-local.sh` (fixture tests, and the DNSid Local tests when it runs); "live" is
`scripts/test-live.sh` ([testing.md](testing.md) has each case's oracle).

| ID | Criterion | Expected | On Vercel | Live cases |
|---|---|---|---|---|
| EDGE-01 | Valid signed request from ACTIVE, approved DNSid identity | Accepted and forwarded to protected origin. | Demo Bank 200 listing only the agent's own account | `allow-trusted` |
| EDGE-02 | Missing or invalid request signature | Rejected at the edge; origin not invoked. | Middleware 403 `SIGNATURE_INVALID` | `deny-unsigned`, `deny-malformed-signature`, `deny-tampered` |
| EDGE-03 | Authenticated caller claims a different DNSid identity | Rejected. | Middleware 403 `IDENTITY_UNVERIFIED` or `SIGNATURE_INVALID` | `deny-other-identity` |
| EDGE-04 | Valid DNSid identity with unapproved governance | Rejected by policy. | Middleware 403 `GOVERNANCE_REJECTED` on `/api/internal`; no other spelling reaches it | `deny-untrusted-governance`, `deny-bypass-restricted-signed` |
| EDGE-05 | DNSid identity is REVOKED | Rejected once fresh lifecycle evidence reflects revocation. | A disposable agent allowed, revoked in the portal, then refused 403 `NOT_ACTIVE`, no redeploy | `allow-trusted` (`MODE=allow`), then `deny-revoked` (`MODE=revoked`) |
| EDGE-06 | Missing, expired, or invalid required DNSid/C2SP evidence | Rejected; no fail-open behavior. | Local only: missing, stale, future-dated and tampered evidence | — |
| EDGE-07 | Verification service, DNS, or log evidence unavailable | Rejected when required verification cannot be completed. | Local only: DNS, status or log down or slower than the 5,000 ms deadline | — |
| EDGE-08 | Request replay or signature expiration | Rejected according to the selected authentication scheme. | `created` an hour old or ahead: 403 `SIGNATURE_INVALID`. Replay within the signature window: **accepted** (a documented limitation, `replay-within-window`) | `deny-expired-signature` |
| EDGE-09 | Caching and origin-bypass checks | No unauthorized request reaches the protected API through cache or direct-origin access. | Vercel's CDN cache, path spellings, the generated deployment URL, middleware headers, plain HTTP | `deny-cache-reuse`, `deny-bypass-deployment-url`, `deny-bypass-path-variants`, `deny-bypass-internal-headers`, `deny-bypass-http` |
| EDGE-10 | Deploy, verify, and tear down integration | Repeatable process with documented commands and expected results. | `scripts/deploy.sh`, `scripts/test-live.sh`, `scripts/teardown.sh` | every live case |

## Additional criteria for Vercel

| ID | What | Live cases |
|---|---|---|
| QS-01 | One input (`DNSID_TRUSTED_GOVERNANCE`) and the Vercel login; one command up, one down; time to the middleware's first 403 measured | — (`deploy.sh` prints it) |
| ADD-01 | Every denial and caught error is the middleware's 403 with `X-DNSid-Decision: deny`, `Cache-Control: no-store` and `{"denied_by":"dnsid-edge","reason":…}` | every `deny-*` case |
| ADD-02 | Signatures verify after Vercel's CDN (HTTP/1.1, HTTP/2, query order); bodies, duplicate signatures and escaped paths refused | `fidelity-*`, `deny-body-on-get`, `deny-duplicate-signature` |
| ADD-03 | Every route to Demo Bank passes the middleware, with the policy of the route it reaches | `deny-bypass-*` |
| ADD-04 | Caller-supplied `X-DNSid-*` and `x-middleware-*` headers never take effect | `strip-spoofed-identity-headers`, `deny-bypass-internal-headers` |
| ADD-05 | Verifications finish within the 5,000 ms deadline or are refused `TIMEOUT` | local; live, each decision record carries `elapsedMs` (2026-11-19: about 1.1 s for a deployment's first allowed request, then 0.15 to 0.33 s) |
| ADD-06 | Revocation measured end to end | `deny-revoked`; no time recorded yet |
| ADD-07 | Replay within the window is accepted and documented | `replay-within-window` |
| ADD-08 | Methods other than GET and HEAD refused | `deny-method` |
| ADD-09 | SDK 0.37.0 pinned with its graph, on Node.js 24.x | local (lockfile pins) |
| ADD-10 | Teardown after an interrupted deploy, never of someone else's project | local (stand-in CLI) |
| ADD-11 | Outbound lookups refuse internal destinations; DNSid Local's settings can't reach a deployment | local |
| ADD-12 | Demo Bank refuses another agent's account and `acct-treasury` itself (`NOT_ENTITLED`) | `deny-not-entitled` |

## Reference results

SKILL.md, "Evidence status of the reference", has what the reference's runs showed and what they didn't. They describe
the reference deployments only: in the user's deployment every case is **not yet tested** until it has run there.
