# Acceptance criteria and live tests

## Acceptance criteria EDGE-01 to EDGE-10

Report evidence for each one. Don't mark any criterion verified without evidence you produced or observed. Where the
original wording names CloudFront, the same criterion applies to the Google Cloud load balancer.

| ID | Criterion | Expected | Live cases (`scripts/test-live.sh`) |
|---|---|---|---|
| EDGE-01 | Valid signed request from ACTIVE, approved DNSid identity | Accepted and forwarded to protected origin. | `allow-trusted`, `app-account-policy` |
| EDGE-02 | Missing or invalid request signature | Rejected at CloudFront; origin not invoked. | `deny-unsigned`, `deny-malformed-signature`, `deny-tampered` |
| EDGE-03 | Authenticated caller claims a different DNSid identity | Rejected. | `deny-other-identity` |
| EDGE-04 | Valid DNSid identity with unapproved governance | Rejected by policy. | `deny-untrusted-governance` |
| EDGE-05 | DNSid identity is REVOKED | Rejected once fresh lifecycle evidence reflects revocation. | `deny-revoked` (`MODE=revoked`) |
| EDGE-06 | Missing, expired, or invalid required DNSid/C2SP evidence | Rejected; no fail-open behavior. | `evidence-freshness` (the rejection paths are local tests) |
| EDGE-07 | Verification service, DNS, or log evidence unavailable | Rejected when required verification cannot be completed. | `deny-verifier-down`, which the report lists under ADD-01 (DNS and log outages are local tests) |
| EDGE-08 | Request replay or signature expiration | Rejected according to the selected authentication scheme. | `deny-expired-signature`; replay within the window is accepted, the documented limitation, shown by `replay-within-window` (replay prevention is not implemented) |
| EDGE-09 | CloudFront caching and origin-bypass checks | No unauthorized request reaches the protected API through cache or direct-origin access. | `deny-cache-reuse`, `deny-bypass-*` |
| EDGE-10 | Deploy, verify, and tear down integration | Repeatable process with documented commands and expected results. | `deploy.sh`, `test-live.sh`, `teardown.sh` runs |

The recipe adds QS-01 (the quick start), ADD-01 (403 from the verifier, the load balancer's 500 when it can't
answer), ADD-02 (request fidelity), ADD-03 (every forwarding rule covered), ADD-04 (forged identity headers), ADD-05
(within the 2,500 ms budget), ADD-06 (revocation timing), ADD-07 (replay within the window), ADD-08 (methods), ADD-09
(the SDK version floor: 0.37.0 pinned; the test against a log stream bundle signed with the new keys not yet run) and
ADD-10 (teardown after a failed deploy), ADD-11 (no trust without a trust setting), ADD-12 (the deploy preview and
update gate) and ADD-13 (security settings at deployment). ADD-11 is tested locally only so far; ADD-12 and ADD-13
each have one live observation (2026-11-19: the preview, the update gate, the teardown preview and one key pin) and
are otherwise tested locally. The recipe's `README.md` summarizes each item's status and known limitations.

## Live tests

```sh
DEPLOY_OUT=<deploy-out.json> DNSID_AGENT_ID=<agent> DNSID_AGENT_KEY_FILE=<private key file> \
  OTHER_AGENT_ID=<another agent, MODE=live only> MODE=<live|allow|revoked> scripts/test-live.sh
```

| Case | Criterion | Expected |
|---|---|---|
| `allow-trusted` | EDGE-01 | 200 from the API for a signed GET by a trusted, ACTIVE agent |
| `evidence-freshness` | EDGE-06 | the verifier's own record of each of 3 served requests: evidence age at most 300 s, completeness mode, cache use, elapsed time within 2,500 ms (needs the login to read Cloud Logging) |
| `verification-timing` | ADD-05 | the same records for 5 requests as deployed, then with `DNSID_LOG_EVIDENCE=full-scan` (a new revision, full log scan) its first request's record, which must be a cold `miss`, and 3 more, each within 2,500 ms; the setting removed afterwards (changes the deployment for a moment) |
| `deny-unsigned`, `deny-malformed-signature`, `deny-tampered` | EDGE-02 | 403 from the verifier, and the API's request log shows nothing for them |
| `app-account-policy` | EDGE-01 | the API's own authorization behind the edge: the agent reads its own account; another agent's is refused by the API (403 `account_not_permitted`), not the verifier |
| `deny-other-identity` | EDGE-03 | 403: signed with one agent's key while claiming another identity |
| `deny-untrusted-governance` | EDGE-04 | 403 `governance_not_trusted` while the trusted list excludes the agent's governance, then allowed again (changes the deployment for a moment) |
| `deny-revoked` (`MODE=revoked`) | EDGE-05 | 403 with a revocation reason **and** the source behind it shows REVOKED: the status document for `identity_inactive`, the authenticated log history for `identity_invalid` or `lifecycle_not_established` |
| `deny-verifier-down` | ADD-01 | the load balancer's 500 while the verifier is scaled to zero, nothing reaches the API, then restored (changes the deployment). Its output line and `report.json` say ADD-01; it is also the live evidence for EDGE-07 |
| `deny-expired-signature` | EDGE-08 | 403 for `created` an hour old and an hour ahead |
| `deny-cache-reuse`, `deny-bypass-run-app`, `deny-bypass-http`, `deny-bypass-uncovered-rule`, `deny-bypass-dotdot`, `deny-bypass-verifier`, `deny-bypass-rewrite` | EDGE-09 | no cached answer; the `run.app` URLs, plain HTTP, an uncovered forwarding rule, `..` paths, the verifier itself and URL-map rewrites give no way around the check |
| `fidelity-http1`, `fidelity-http2`, `fidelity-escaped-path`, `fidelity-query-order`, `fidelity-duplicate-headers`, `deny-body-on-get`, `deny-body-on-get-chunked`, `deny-body-on-get-h2` | ADD-02 | signatures verify after the load balancer; an escaped unreserved character reaches the verifier and Demo Bank as the same path; reordered or duplicated signature fields are refused; requests with content are refused before Demo Bank (the load balancer's own 400, or the verifier's 403) |
| `strip-spoofed-identity-headers` | ADD-04 | the API sees only the verifier's identity headers |
| `deny-forged-identity` | ADD-04 | with the API's own `run.app` URL opened for a moment, forged identity headers are refused by the API itself (403 `identity_attestation_required` without an attestation, `identity_attestation_invalid` with a forged one); the URL closed again (changes the deployment for a moment) |
| `replay-within-window` | ADD-07 | the same request twice within 300 s is allowed both times (documented limitation) |
| `deny-method` | ADD-08 | POST, PUT and DELETE refused with 403 |

`MODE=live` runs every case but `deny-revoked` and changes the deployment for a moment (approval gate); `MODE=allow`
only `allow-trusted`; `MODE=revoked` only `deny-revoked`, against an agent the user has already revoked, signed with
that agent's own key (`DNSID_AGENT_ID="$DNSID_REVOKED_AGENT_ID" DNSID_AGENT_KEY_FILE="$DNSID_REVOKED_AGENT_KEY_FILE"`).
Each case carries one criterion in the output and in `report.json`, the one in the table above. In the user's
deployment, report each case as **PENDING** until it has run there. How to read the results: [testing.md](testing.md).

**Reference results.** On the maintainers' test deployments, each made from nothing and torn down afterwards, all 30
`MODE=live` cases and `deny-revoked` passed on 2026-11-14, on 2026-11-16, for recipe 0.1.0 on 2026-11-18, for
recipe 0.1.1 on 2026-11-19 (an agent revoked earlier) and for recipe 0.1.3 on 2026-11-22. Not established by those runs: the
log path of `deny-revoked` (the refusals came from the status check), a revocation propagation bound, the Application
Default Credentials login, and teardown after a deployment interrupted live at each step. Those results describe the
reference deployments only. The preview, the update gate, one key pin (`--settings`) and the teardown preview ran once
on a deployment, on 2026-11-19; other nondefault settings and an update of the trusted list have not.
