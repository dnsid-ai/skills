# Architecture summary

```
agent ──HTTPS──▶ <service>.edgecompute.app   the verifier: the Compute program itself (src/verifier/)
                   │  static backend  doh     DNS over HTTPS (cloudflare-dns.com, AD bit = DNSSEC-validated)
                   │  dynamic backends        each evidence host, target = an address the verifier validated
                   ▼  allowed only: verifier's X-DNSid-* headers + origin secret, no body, CacheOverride("pass")
                 origin (static backend `origin`): Demo Bank
```

## Checks, in order (src/verifier/handler.js, decide.js)

1. `Host` is the service's own name; the scheme is HTTPS (`wrong_host`, `insecure_scheme`).
2. GET or HEAD; no `Content-Length` other than 0; no `Transfer-Encoding` (`method_not_allowed`, `body_not_allowed`).
   Compute JavaScript can't see a GET's body at all, so unframed content (HTTP/2 DATA without `Content-Length`) is
   discarded, never forwarded: the origin request is built with no body.
3. A route from the Config Store, matched on a path-segment boundary (`no_route` otherwise).
4. Exactly one RFC 9421 signature with a `keyid` and a `created` within 300 s (30 s skew), checked before any fetch
   (`unsigned`, `malformed_signature`, `signature_count`, `signature_expired`).
5. The SDK's `verifySignedHttpRequest` with the route's `trustedEntities`: the signature over at least `@method`,
   `@authority`, `@target-uri`; the identity's `_dnsid` record, entity keys (`ek`), operational keys (`ku`), status
   (`su`) and its issuance binding in the log.
6. An explicit governance check (exact `gi`, optional entity-key pins).
7. `verifyNonRevocation()`: the log must say ACTIVE.
8. Evidence freshness: no older than 300 s, no more than 5 s ahead.
9. The deadline (2,500 ms) once more, then the origin.

## Per request

A fresh sandbox per request (Fastly's default), so every verification object is built per request: the managed log
registry and its checkpoint store, the identity verifier, a request-scoped identity cache (the SDK's default arms
timers, which keep a sandbox alive). The verification runs twice: a rehearsal that records the log's Ed25519 checks,
Web Crypto verifying them, then the authoritative pass (src/verifier/prewarm.js; see fastly-constraints.md).

## Response contract

| Status | Producer | When |
|---|---|---|
| 403 | Verifier: `X-DNSid-Decision: deny`, `X-DNSid-Reason`, `{"denied_by":"dnsid-edge","reason":…}` | Every decision to deny and every error it catches |
| 403 | Demo Bank: `{"denied_by":"demo-bank","reason":…}` | No or wrong origin secret; an account the agent doesn't own; no verified identity |
| 308 | Fastly | Plain HTTP to `edgecompute.app` |
| 400 | Fastly | A GET or HEAD framing content (`Content-Length`, chunked), before the program (observed live) |
| 500 | Fastly | An uncaught exception or other trap |
| 503 | Fastly | CPU or runtime limit, including a dynamic-backend registration blocked past it |

Allowed responses are the origin's, with `X-DNSid-Decision: allow` and timing headers (`X-DNSid-Elapsed-Ms`, the
verifier's time up to forwarding; `X-DNSid-Origin-Ms`, the origin's response time, apart; `X-DNSid-Backend-Requests`,
`X-DNSid-Dynamic-Backends`, `X-DNSid-Evidence-Age-Ms`). Every request logs one JSON line.

The deadline covers everything before forwarding, the Secret Store read included: the read is raced against the
deadline and the deadline is checked once more with nothing awaited between that check and the origin request.

## What the origin receives

The caller's headers minus `X-DNSid-*`, `X-Origin-Auth` and hop-by-hop or framing headers; plus
`X-DNSid-Verified-Domain`, `X-DNSid-Governance`, `X-DNSid-Evidence-Age-Ms` and `X-Origin-Auth: <origin secret>`.
`Authorization` and the caller's other headers pass through unchanged. The path and query are exactly the verified ones.
