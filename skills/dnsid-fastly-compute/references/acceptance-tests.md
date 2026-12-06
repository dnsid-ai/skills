# Acceptance cases

| Criterion | Live case(s) | Local evidence |
|---|---|---|
| EDGE-01 valid, ACTIVE, approved identity → forwarded | `allow-trusted` | handler.test "allowed requests"; edge.test "an allowed request, end to end in the runtime" (local identity, stub log); the hosted probe in Viceroy |
| EDGE-02 missing or invalid signature → rejected, origin not invoked | `deny-unsigned`, `deny-malformed-signature`, `deny-tampered` | handler.test; edge.test |
| EDGE-03 claims a different identity | `deny-other-identity` | handler.test; edge.test (foreign keys on a stub-log identity: `signature_invalid`, `key_not_found`; the recorded identity resolved, then refused) |
| EDGE-04 unapproved governance | `deny-untrusted-governance` | handler.test; evidence.test; doh-address-decide.test (malformed and duplicate trust entries) |
| EDGE-05 revoked | `deny-revoked` (MODE=revoked), with an agent still refused as `revoked`: one whose record has since been withdrawn is `identity_not_found`, which fails the case and proves nothing about revocation | handler.test (status REVOKED; log REVOKED with status ACTIVE); evidence.test |
| EDGE-06 missing, stale or invalid evidence | — | evidence.test (each with its reason), test-builds.test (a forged cosignature and a changed tile on a full scan), edge.test (probe) |
| EDGE-07 dependencies unavailable | — | handler.test, transport.test, evidence.test, edge.test |
| EDGE-08 expiration (replay accepted, ADD-07) | `deny-expired-signature`, `replay-within-window` | handler.test |
| EDGE-09 cache and origin bypass | `deny-cache-reuse`, `deny-bypass-origin-direct`, `deny-bypass-origin-forged-secret`, `deny-bypass-http`, `deny-bypass-fronting`, `deny-bypass-dotdot`, `deny-bypass-unrouted-path` | handler.test; edge.test (Demo Bank direct) |
| EDGE-10 deploy, verify, tear down | (the deployment) | scripts.test (incl. the refusal over a deployment, `--dry-run`, `--update` keeping the deployed trust, teardown's `--dry-run` and refusal), inventory.test, infra-policy.test (Terraform's own test) |
| QS-01 quick start: one optional input, `fastly auth login`, one command up, one down, time to a working endpoint | (the deployment) | scripts.test, selfcheck.test |
| ADD-01 response contract: the verifier's 403 for every denial; Fastly's own 308, 400, 500, 503 where it decides | every deny case; `forced-cpu-overrun` (`scripts/test-perf.sh`) | handler.test; edge.test (uncaught exception → 500); test-builds.test |
| ADD-02 request fidelity | `fidelity-http1`, `fidelity-http2`, `fidelity-escaped-path`, `fidelity-query-order`, `fidelity-duplicate-headers`, `fidelity-host-case`, `deny-body-on-get`, `deny-body-on-get-chunked`, `discard-body-on-get-h2` | handler.test; edge.test (raw HTTP/1.1) |
| ADD-03 the runtime runs what the verifier needs | `allow-trusted` | shims.test; evidence.test (the log's checks on the shims); edge.test (Web Crypto Ed25519 in Viceroy) |
| ADD-04 forged identity headers stripped | `strip-spoofed-identity-headers` | handler.test |
| ADD-05 budgets | `budget-timings`, `saturate-dynamic-backends`; `cold-and-repeated`, `cpu-time`, `forced-full-scan`, `forced-full-scan-cpu-time` (`scripts/test-perf.sh`). `cpu-time` fails on the reference's own deployment: about 410 ms against Fastly's documented 50 ms (testing.md) | handler.test, transport.test, test-builds.test (a recorded full scan within the caps) |
| ADD-06 revocation measured end to end | `deny-revoked` after `allow-trusted` | — |
| ADD-07 replay within the window (a known limitation) | `replay-within-window` | handler.test |
| ADD-08 other methods | `deny-method` | handler.test; edge.test |
| ADD-09 SDK 0.37.0 and js-compute 4.2.0 pinned with their graph | — | the lockfile; evidence.test (a stream bundle signed with the logs' current keys) |
| ADD-10 teardown after a failed deploy | (the deployment) | scripts.test (teardown), inventory.test |
| ADD-11 destinations | — | transport.test, edge.test, evidence.test |
| ADD-12 the origin's own authorization; credentials pass through | `deny-app-authorization`, `passthrough-authorization-header` | demo-bank.test; edge.test (the allowed request gets its own account only) |

The recipe's `README.md` summarizes each item's verification status and known limitations.

Status in the user's environment: every live case is PENDING until it has run against their deployment.
