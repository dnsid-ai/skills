# DNSid SDK 0.37.0 APIs used

Exact versions: `@dnsid-ai/sdk`, `@dnsid-ai/protocol`, `@dnsid-ai/transport`, `@dnsid-ai/log-c2sp-tlog` and
`@dnsid-ai/http-signatures`, all `0.37.0`, with `overrides` pinning `@dnsid-ai/jose`, `@dnsid-ai/registry` and
`@dnsid-ai/web-bot-auth` to `0.37.0`. `@dnsid-ai/transport` is an **optional** peer of the SDK: pin it directly, or the
deployment fails at start (`INTERNAL` on every request). 0.37.0 is the floor: it trusts the new stream-bundle keys
that earlier versions reject. The Node packages need Node.js `^22.23.4 || ^24.22.1 || >=26.12.1`.

## Verifier (middleware)

| API | Package | Use |
|---|---|---|
| `createDnsidManagedVerificationRegistry()` | `log-c2sp-tlog` | Explicit trust in the SDK's DNSid-managed log catalog. Checkpoints capped at ten minutes old; in-memory checkpoint store by default; its default fetcher requires HTTPS and 200 and refuses redirects. |
| `createC2spTlogVerificationRegistry({ policyDocument, transport, checkpointMaxAge, requestTimeoutMs })` | `log-c2sp-tlog` | DNSid Local's own policy (the `local` target only). |
| `createNodeIdentityVerifier({ transport?, verification: { dnssecMode, trustedEntities } }, { logRegistry })` | `sdk/node` | Verify-only identity resolver; `trustedEntities` is enforced in `verifyDomain` (`CounterpartyNotAccepted`), cache hits included. |
| `new HttpSignaturesProfile({ domain, identityResolver, httpMessageSignatures: { maxAge, clockSkew } })` | `http-signatures` | `domain` names the verify-only profile; not a trust input. |
| `profile.verifySignedHttpRequest(request)` → verified identity | `http-signatures` | Signature, `created` window, key in the signer's JWKS, identity verification. The `nonce` is parsed; replay tracking is the caller's. |
| `identity.record.governanceId()` | `protocol` | The signer's `gi`, for the per-route trust check. |
| `identity.signingKeyThumbprint` | `protocol` | Matched against optional `entityKeyThumbprints` pins. |
| `identity.verifyNonRevocation(at)` → `{ loggedState, freshnessTime, completenessMode, … }` | `protocol` | C2SP lifecycle evidence. Takes no per-call cancellation. |

`VerificationError.code` values the recipe maps: `CounterpartyNotAccepted` → `GOVERNANCE_REJECTED`; `StatusNotActive`
→ `NOT_ACTIVE`; `DNSResolution`, `DNSSECFailed`, `RecordNotFound`, `KeyNotFound`, `TLSError`, `HTTPError`,
`KeyAgeExceeded`, `StatusUnavailable`, `LogError` → `IDENTITY_UNVERIFIED` (but a `LogError` "domain <d> is REVOKED" /
"was revoked" / "retired" → `NOT_ACTIVE`); `SignatureInvalid`, `RecordInvalid` and anything else → `SIGNATURE_INVALID`.

## Signer (client)

| API | Use |
|---|---|
| `LocalKeyProvider.fromFile(path)`, `provider.signingKey()` | `sdk/node`: loads a private JWK file (a portal download as-is) |
| `signHttpMessage(request, { label, components, keyId, alg, created, nonce }, provider, key)`, `generateNonce()` | `http-signatures`: the recipe's `scripts/lib/sign.mjs` |

## Pitfalls

- With `fetchJson` injected, `createNodeIdentityVerifier` refuses `transport.caBundlePath` and
  `privateAddressHosts`; pass only `dnsServer`. A deployment injects nothing.
- `transport` settings are for DNSid Local only; the defaults guard every fetch (HTTPS only, resolved addresses checked
  against private, loopback, link-local, CGN and other reserved ranges, redirects re-checked or refused).
- The overall verification budget defaults to 30 s; the middleware's 5,000 ms deadline answers first, and abandoned
  work continues under the SDK's budget.
- `dnssecMode: "validated"` or `"required"` refuses every agent (`DNSSECFailed`): the bundled resolvers report UNKNOWN.
