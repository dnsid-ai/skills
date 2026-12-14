# Architecture

## Request flow

```
agent ──HTTPS──▶ global external Application Load Balancer (EXTERNAL_MANAGED, port 443 only)
                   │  authorization policy (CUSTOM) on the forwarding rule
                   ▼
                 authorization extension (ext_proc over gRPC, fail_open = false, 3,000 ms timeout,
                                          every request header forwarded)
                   │                      ▲
                   ▼                      │ continue (identity headers set) or 403 with a reason code
                 verifier on Cloud Run (HTTP/2 cleartext, ingress: internal and Cloud Load Balancing,
                                        default URL disabled)
                   ▼ requests the policy lets through
                 the protected API on Cloud Run (same ingress, default URL disabled; checks the verifier's
                                                 attestation before trusting identity headers)
```

For each request the load balancer sends the request headers on one ext_proc stream. The verifier:

1. decodes the headers message strictly (`src/ext-proc.ts`);
2. refuses anything but `GET` or `HEAD` without content (`src/preconditions.ts`);
3. verifies the RFC 9421 signature with the SDK: exactly one signature, covering at least `@method`, `@authority` and
   `@target-uri`, with a `keyid` and a `created` time at most 300 s old and at most 5 s ahead (`src/signature.ts`; a
   deployment's `--settings` can tighten both);
4. resolves the signer's DNSid identity: the `_dnsid` TXT record, its key documents, its transparency-log evidence
   (`src/identity.ts`), and checks the governance against the trusted list;
5. checks the lifecycle: ACTIVE, with witnessed non-revocation evidence at most 300 s old (`src/lifecycle.ts`);
6. answers a continuation that removes every caller-supplied `x-dnsid-*` header and sets `x-dnsid-verified-domain`,
   `x-dnsid-governance-id` and its `x-dnsid-attestation` of them (`src/attestation.ts`), or an immediate 403 with `Cache-Control: no-store` and the reason code as the body
   (`src/response.ts`).

The whole verification runs within a 2,500 ms budget; past it the request is refused
(`verification_budget_exhausted`), inside the load balancer's 3,000 ms callout timeout.

## What DNSid decides, and what Google Cloud's own controls do

| Decided by the verifier (DNSid) | Done by the platform |
|---|---|
| Is the request signed, unchanged, recent? | TLS termination, routing (URL map) |
| Whose key signed it, and is that a DNSid identity? | That requests pass the authorization extension (the `CUSTOM` policy on the forwarding rule) once the policy is in force; it takes effect gradually, and the API's check of the verifier's attestation refuses what gets past it meanwhile |
| Is its governance trusted? | That the API can't be reached another way (Cloud Run ingress, disabled default URLs) |
| Is it ACTIVE, with fresh log evidence? | Blocking the request when the verifier can't answer (`fail_open = false`) |
| Which identity headers the API receives | Caching: Cloud CDN is off |

Keep this distinction when explaining results: a 403 with a reason code is DNSid's decision; a 500 is the load
balancer's when the verifier didn't answer; a request that never passed the extension is a configuration problem,
not a DNSid one.

## Reason codes (403 bodies)

| Code | Meaning |
|---|---|
| `signature_missing` | No `Signature` or `Signature-Input` |
| `signature_invalid` | The signature doesn't verify (changed after signing, wrong key) |
| `authority_not_served` | A signed request whose `:authority` isn't one the deployment serves (`DNSID_SERVED_AUTHORITIES`, the load balancer's address): signed for another host. Checked after the signature fields are found, before the signature is verified |
| `signature_ambiguous`, `signature_malformed`, `signature_label_mismatch`, `signature_coverage_insufficient`, `signature_keyid_missing`, `signature_created_missing`, `signature_expired`, `signature_created_in_future`, `signature_lifetime_invalid`, `signature_key_unknown`, `signer_lookup_failed` | The signature's shape, coverage, timing or key, each named |
| `identity_not_found` | No `_dnsid` record for the claimed domain |
| `identity_invalid` | The identity's records or log evidence don't hold up (a REVOKED log history, seen first here, included) |
| `identity_inactive` | The status document says it is not ACTIVE (revoked or retired) |
| `identity_unavailable` | DNS, a key set, the status document or the log couldn't be read |
| `governance_not_trusted` | A valid identity whose governance isn't in the trusted list |
| `lifecycle_not_established`, `lifecycle_unavailable`, `lifecycle_evidence_invalid`, `lifecycle_evidence_stale`, `identity_evidence_expired` | Non-revocation not established from valid evidence at most 300 s old |
| `authority_missing`, `authority_ambiguous`, `path_missing`, `path_ambiguous`, `header_not_representable`, `target_not_representable` | The request's target or a header can't be represented exactly as signed |
| `method_not_allowed`, `body_indicated`, `body_not_ruled_out`, `method_missing`, `method_ambiguous`, `malformed_headers_message` | Not a GET or HEAD without content, or an unreadable headers message |
| `verification_budget_exhausted`, `verification_cancelled` | Verification didn't finish within 2,500 ms, or the stream was cancelled |
| `internal_error`, `identity_headers_excessive`, `identity_header_invalid`, `response_too_large`, `unexpected_message` | The answer couldn't be built safely; refused |

A plain `500` (not the verifier's body) means the load balancer blocked the request because the verifier didn't answer.

## Trust

- Production (`src/identity.ts`, `PRODUCTION_BACKEND`): the DNSid-managed logs bundled with the SDK, the system DNS
  resolver and trust roots, no private-address exceptions.
- Local mode only (`local/backend.ts`): DNSid Local's log policy, DNS server, CA bundle and a `.test`-only
  private-address exception, from `dnsid local env`. Nothing in `src/` reads these settings, and the image copies only
  `src/` and `proto/`.
