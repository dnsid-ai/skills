# The evidence transport (src/verifier/transport.js)

Every fetch for an identity's documents (`ek`, `ku`, `su`) and its log evidence, and every DoH query, goes through it.

## Destination policy

1. The URL is `https:`, port 443 (or none), no userinfo, and its host is a lowercase multi-label DNS name that isn't an
   IP literal or `localhost`. Otherwise `destination_not_allowed`, before any request.
2. The host's A records (AAAA only when there is no A) come from DoH. If **any** address in the answer is non-public,
   the fetch is refused (`unsafe_destination`): mixed answers and CNAMEs to private names are refused, not filtered.
   Non-public is the SDK transport's own `isUnsafeIp` list (0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12,
   192.0.0/24, 192.0.2/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4 and above; `::`, `::1`, fc00::/7,
   fe80::/10, ff00::/8, 2001:db8::/32, 2002::/16, 2001::/32; mapped and compatible IPv4 as IPv4), plus NAT64
   (64:ff9b::/96 by its embedded IPv4; 64:ff9b:1::/48 refused) and fec0::/10. Anything that doesn't parse is unsafe.
3. A dynamic backend per (host, address), named `ev-<16 hex of SHA-256(host|address)>`, `target` = the first validated
   address on 443, `useSSL`, `sniHostname`, `certificateHostname` and `hostOverride` = the host. Fastly connects to that
   literal address, so a rebinding resolver can't move the connection; the certificate must still match the name.
4. Any 3xx is `redirect_refused` (Viceroy returns the 3xx to the program; nothing follows it). Only an `Accept` header
   is sent. Bodies are read in chunks and cancelled at the cap (`response_too_large`). Any other non-200 answer to an
   `ek`, `ku` or `su` fetch reaches the SDK as its `HTTPError`, so the SDK still reads the status it fetches beside the
   keys: a revoked agent whose keys answer 410 Gone is `revoked`, and `evidence_unavailable` only when no non-active
   status is established.
5. Log evidence only from `log.dnsid.ai` and `log.partners.dnsid.ai` (`log_not_allowed`), never cached.

## The five C2SP guarantees, and the tests that fail without them

| Guarantee | Implemented by | Tests |
|---|---|---|
| `httpsOnly` | rule 1 | transport.test.mjs "destinations"; edge.test.mjs port/http cases |
| `rejectsRedirects` | rule 4 | transport.test.mjs "redirects"; edge.test.mjs `case-redirect.test` |
| `validatesAllResolvedAddresses` | rule 2 | transport.test.mjs "resolved addresses"; edge.test.mjs private/mixed cases; evidence.test.mjs private log host |
| `connectsToValidatedAddress` | rule 3 | transport.test.mjs "the connection is bound"; evidence.test.mjs (every replayed fetch must use the recorded validated target) |
| `boundsResponseDuringRead` | rule 4 | transport.test.mjs "bounded responses"; edge.test.mjs `case-big.test` |

The guarantees rest on two things the program doesn't control: the DoH resolver's answer, and Fastly connecting to the
`target` it is given. Say so when you report.

## Budgets per request

2,500 ms; 24 backend requests; 4 dynamic backends; 1 MiB per JSON document or DoH answer; 2 MiB per log response;
8 MiB in total. Evidence fetched once is reused within the request (the stream bundle the binding check and the
non-revocation check both read costs one request).
