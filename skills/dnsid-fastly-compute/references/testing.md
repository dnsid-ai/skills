# Testing

## `scripts/test-local.sh` (no account, no agent)

Unit and policy tests (`tests/unit/`, Node, run by `make test` and `scripts/test-local.sh`):

- `handler.test.mjs`: the handler end to end with fixture identities, the real SDK identity verifier and the real transport over a fake
  Fastly platform; the log is a stub. Allowed, every refusal, framing, routes, deadline and response contract.
- `transport.test.mjs`: the destination policy and the five guarantees (see evidence-transport.md), caps, caching.
- `evidence.test.mjs`: recorded public evidence of a hosted identity (`tests/recordings/hosted-evidence.json` and
  `tests/recordings/full-scan-evidence.json.gz`) verified by the SDK's DNSid-managed registry through the transport,
  with the clock at the capture time; stale, future, tampered, revoked and other variants, each refused with its
  specific reason, and the same evidence through the crypto shim's JavaScript Ed25519 (including overlapping two-pass
  verifications and forged witness cosignatures).
- `shims.test.mjs`, `demo-bank.test.mjs`, `doh-address-decide.test.mjs` (the policy loader too: a second `#` or a
  governance ID twice is `config_unavailable`).
- `selfcheck.test.mjs`: the deploy's prerequisite self-check.
- `infra-policy.test.mjs`: with Terraform on the PATH, Terraform's own test of `infra/`
  (`infra/tests/deployment.tftest.hcl`, a mock Fastly provider: the domains, the Config Store entries, the origin
  backend, the store links, a malformed trust list refused; it pins the reference's values, guardrail 5), and a
  mixed-case pin reaching the verifier unchanged.

Side effects: `scripts/test-local.sh` runs offline unit tests and removes its temporary state. The skill's own tests
(`<skill-directory>/scripts/`: `bound-fetch.test.mjs`, `sign-request.test.mjs`, `check-policy.test.mjs`) remove their
temporary folders. `bound-fetch.test.mjs` makes CA-signed certificates with `openssl`: with LibreSSL (macOS's system
one) it exits early naming OpenSSL (see `troubleshooting.md`); `sign-request.test.mjs` and `check-policy.test.mjs`
pass with either.

The recording is public data (the partners log and the hosted identity's hosts); re-record it through the verifier's
transport if the identity or the log changes.

## What local tests can't show

A complete allowed request with real DNSid evidence needs an agent's private key (live `allow-trusted`). DNSid Local
needs Docker, so locally the allowed request runs end to end through the built verifier in Viceroy with an identity the
test makes (real keys, a signed record, its documents on local HTTPS hosts) and a stub log; recorded hosted evidence
covers the real log path. Fastly's
own behavior (308, the 400 for framed GET content, routing by `Host`, HTTP/2 handling, CPU time, dynamic-backend enablement and saturation, domains) is live only.

## `scripts/test-live.sh`

`MODE=live` runs every case but `deny-revoked`; `MODE=allow` only `allow-trusted`; `MODE=revoked` only `deny-revoked`
(three freshly signed requests with the revoked agent's own key, against the deployment that allowed it before, with
controls before, between and after). `deny-revoked` needs an agent revoked recently: a revoked agent's record can be
withdrawn later (seen two days after a revocation), it is then refused as `identity_not_found`, and the case fails
with a `NOTE` saying so; it never passes on that. Each case checks status, producer and Demo Bank's records for its `X-Test-Id`
(ingress, protected access). Controls go before the first case, after every tenth and after the last, in every mode:
an observation control (straight to Demo Bank: its ingress must be on record) and, where an active identity's key is
supplied (always in `live` and `allow`; `CONTROL_AGENT_ID`/`CONTROL_AGENT_KEY_FILE` in `revoked`), an allowed identity
control. Every control must be recorded, after a settle time (`LIVE_EVIDENCE_SETTLE_S`, 60), or every "no ingress"
assertion fails as no evidence: a missing observation never passes. Demo Bank keeps its records in a KV Store (one-hour
TTL, the same from every Fastly location), and answers `503 evidence_unavailable` rather than act on a request it
couldn't record. The closing lines give one case each: `PASS <case>  origin evidence: as expected`, or `FAIL <case>
expected …, got …; origin evidence: …` ("as expected" there is about Demo Bank's records only).

## `scripts/test-perf.sh`

**Against the plain deployment** (`DEPLOY_OUT` the ordinary `deploy.json`, the agent and its key file, `PERF_OUT`, the
user's Fastly login): `cold-and-repeated` (the first request and ten more, each allowed within 2,500 ms, 24 backend
requests, 4 dynamic backends) and `cpu-time`, Fastly's CPU time for those eleven requests from the historical stats
API (`compute_execution_time_ms` / `compute_requests`, which Fastly calls "active CPU time"), held to the 50 ms Fastly
documents for one execution. Run it when nothing else has called the verifier for two minutes: the stats are per
minute. It also reports how many of those requests Fastly answered 200 and 503 and how many it ended at its vCPU limit.

**`cpu-time` fails on the reference's own deployments, and is left failing.** On 2026-11-19: 412.7 and 406.0 ms per
request on one deployment, 417.0 ms on another (eleven requests each), every request allowed and, by Fastly's
counters where they were read, every one answered 200; a refusal costs about 7 ms. So an allowed verification uses about eight times the
documented limit, and that account didn't enforce it. Fastly says the limits vary with the account and the service
order, and that a program over its vCPU limit is ended with a 503: report the user's own figure, never move the 50 ms
(guardrail 5), and say that behavior under an enforced 50 ms limit was not tested.

Performance cases on separate, test-only deployments (`scripts/deploy.sh --test-build full-scan|cpu-overrun`, torn
down with `scripts/teardown.sh --test-build <name>`): the verifier wrapped by `scripts/lib/test-builds.mjs`,
packaged as `pkg/test/dnsid-edge-<name>.tar.gz`; the published package contains none of it (a unit test checks). `full-scan` withholds the stream bundle so the log package scans the log (each response must say
`X-DNSid-Stream-Bundle: withheld` and be allowed within 2,500 ms, 24 backend requests, 4 dynamic backends);
`cpu-overrun` burns 200 ms of CPU after an allowed verification (Fastly's bare 503, no Demo Bank ingress). Fastly's CPU
time comes from the historical stats API (`compute_execution_time_ms` / `compute_requests`, per minute) with the user's
Fastly login: the CPU cases check the per-minute average per request, not any one request's maximum; without a login
they fail as not measured. `scripts/test-live.sh` doesn't make these deployments. Replayed locally, with the clock
frozen at the recording's time, a full scan completes within the request caps (not timed); over the network, from the maintainers' build machine, it took 1.3 to 4.3 s in Node (four runs,
2026-11-18), against the 2,500 ms budget, so `forced-full-scan` needs the live measurement before any claim about time
or CPU on Fastly. Neither test build has run on Fastly; where a plain verification isn't stopped at 410 ms of CPU,
`cpu-overrun`'s extra 200 ms can't be expected to bring Fastly's 503.
