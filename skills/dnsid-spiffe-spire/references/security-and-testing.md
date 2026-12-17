# Security, disclosures, and testing

## Contents

- Limitations to disclose, always
- Local shortcuts versus production
- What recipe 16 demonstrates, and what it does not
- Test matrix
- Negative cases
- Representative requests

The four decisions (DNSid identity verification, federation trust, workload authentication,
authorization) are in `SKILL.md`. Keep them separate in code, logs, and tests: a DNSid-approved
peer's workloads still need authorization, and DNSid never sees workload traffic.

## Limitations to disclose, always

1. **The federation statement is a local convention**, not part of DNSid.
2. **The operational key signs it; the entity key does not.** In the recipe the bundle fetch is not
   TLS-authenticated, so whoever controls both that key and the bundle response can get a CA
   installed, until the signer is revoked.
3. **Trust on first use** of the entity-key pin and the log policy, unless they were confirmed out
   of band.
4. **Established TLS sessions survive withdrawal.** Ending them is connection policy.
5. **A stopped or crashed controller leaves trust installed.** Federated bundles have no expiry.
6. **Revocation detection is poll-based.** Each cycle performs a full verification. The time until
   enforcement depends on polling, verification duration, and propagation. Observed timings are
   not guaranteed upper bounds.
7. **Any failure withdraws**, including a brief outage of the publisher, DNS, or the registry.
   Anyone who can interfere with the statement or bundle fetch can force a withdrawal (an outage).
8. **A restart forgets** the trusted checkpoints and the last accepted `seq` (in-memory in the
   recipe).
9. **Credential minimization is not isolation.** Processes under the same OS user can read each
   other's files; on DNSid Local the registry API key is stored in files under the instance's state
   directory.
10. **Single witness and no DNSSEC** in a local setup; the status URL is served by the registry.
11. **Log rollback and fork detection have only offline test coverage** in the current recipe.
12. **Only the directions you gated are gated.** In the recipe, the reverse direction is standard
    SPIFFE federation.

## Local shortcuts versus production

| Recipe 16 (DNSid Local) | Production |
|---|---|
| Entity-key pin captured at bootstrap from the key at the signer record's `ek=` URL, accepted only if `gi` is the configured governance ID and the URL is HTTPS on that domain | Confirm the thumbprint with the peer out of band |
| Log policy read once from `DNSID_LOG_POLICY_URL` | Log keys, independent witnesses, and quorum obtained out of band |
| Bundle fetch without TLS verification, protected only by coverage | Authenticate later fetches with the approved bundle (recommendation) |
| Statement served over plain HTTP on `127.0.0.1` | HTTPS (the signature protects integrity, not availability) |
| Checkpoints and last `seq` in memory | Persisted (recommendation) |
| Host processes under one OS user; SPIRE reached through `docker compose exec` | Separate principals; the SPIRE admin socket or an admin SPIFFE ID only |
| Signer key in files on disk | KMS or HSM |
| Fresh signer on every bootstrap | Deliberate, approved signer changes; never replace a revoked signer automatically |
| Poll 5 s, freshness 300 s, statement lifetime 900 s | Values from the user's risk policy |

## What recipe 16 demonstrates, and what it does not

**Demonstrated** (the recipe's README and `verify/verify.sh`; `make verify` runs the offline tests,
a fresh bootstrap, and the three acts with every check asserted, and the cookbook's CI runs it on
Linux):

- Act 1: no statement → `DENY NONE BINDING_UNAVAILABLE`; internal mTLS works; the cross-domain call
  fails at the SPIFFE layer.
- Act 2: `ALLOW INSTALLED` with the DNSid evidence (signer, governing organization, pinned entity
  key, registry status, log status); a new cross-domain handshake succeeds and the peer's allow-list
  admits the caller. The processes' environments hold what they should, checked by variable name
  only: the publisher has no registry API key, and the controller has no `DNSID_*` variables.
- Act 3: revocation → `DENY WITHDRAWN` on the controller's own cycle, confirmed in SPIRE; new
  cross-domain handshakes fail; the session opened earlier keeps working; internal mTLS is
  unaffected; later cycles keep denying.
- A killed controller leaves trust installed (README, "What goes wrong").

**Not demonstrated:** live log rollback or fork detection; CA rotation; DNSid key rotation; mutual
gating; several peers; Pattern B; hosted (non-local) DNSid; Kubernetes; HA. Durable checkpoints,
persistent `seq`, authenticated bundle fetches, and grace periods are not implemented at all. In the
user's environment, every test is **pending** until it has run there.

## Test matrix

Test at the level where the behavior lives, and assert **which layer** failed.

| Area | Positive | Negative (expected reason → action) |
|---|---|---|
| Policy load | Valid file loads | Missing or unknown key, empty pin list, signer pattern outside the governance ID → load error |
| Statement rules | Valid statement; `iss` case and trailing dot normalized | One test per reason in `federation-design.md` → withdraw |
| Coverage | Served ⊆ signed installs; signed-not-served allowed; JWT keys stripped | Served-not-signed → `BUNDLE_NOT_COVERED`; no X.509 authority → `BUNDLE_INVALID` |
| Verifier | A new manager per call, sharing one checkpoint store | Wrong organization or key → `GOVERNANCE_NOT_APPROVED`; logged state not ACTIVE → `IDENTITY_NOT_ACTIVE`; rollback or fork → `LOG_INCONSISTENT`; future witness time → `EVIDENCE_STALE` |
| SDK mapping | — | One test per mapped code and category; unknown codes keep `DNSID_<code>` |
| Decisions | `INSTALLED`, then `UNCHANGED`, then `UPDATED` | Any failure → `WITHDRAWN` or `NONE`; SPIRE refuses → `WITHDRAW_FAILED` and unhealthy; failed apply → `APPLY_FAILED`, bundle removed |
| Fail closed | — | An exception anywhere in the cycle → `CONTROLLER_ERROR`, withdraw |

End to end (real SPIRE and DNSid; each run needs approval): no statement → DENY; valid statement →
ALLOW; an SVID that is not on the allow-list → handshake succeeds, then the application refuses;
wrong pin → `GOVERNANCE_NOT_APPROVED`; revoke a throwaway signer → `DENY WITHDRAWN`, new handshakes
fail; an established session across revocation keeps working; the controller stopped → the health
check fails and trust stays.

## Negative cases

- **Another organization signs for the peer's trust domain:** stopped by the pin →
  `GOVERNANCE_NOT_APPROVED`. The recipe's "What to try next" changes one character of the pin. A
  second real governance domain changes shared DNSid state, so ask first.
- **The approved organization claims an unapproved trust domain:** `TRUST_DOMAIN_NOT_BOUND`.
- **Tampered JWS:** change one payload character → `BINDING_SIGNATURE_INVALID`. Record which SDK code
  you actually saw.
- **Replay:** accept `seq = N`, then present `N − 1` → `BINDING_ROLLBACK`.
- **Stale evidence:** in unit tests, a verifier double raising a stale log error → `EVIDENCE_STALE`.
  Never shorten a deployed freshness window to provoke it.

## Representative requests

| Request | Path |
|---|---|
| "Gate federation between our two SPIRE trust domains with DNSid" | New federation, Pattern A, one direction; policy with out-of-band pins; test matrix |
| "We already federate with a partner; add DNSid verification" | Existing federation: baseline, run without writes, approved cutover; warn about competing writers |
| "Make it mutual" or "add three partners" | One publisher, controller, policy, and state per direction and per peer; mark it untested |
| "When the partner is revoked, kill their connections" | Withdrawal stops new handshakes only; add connection policy and test it |
| "Let the peer bundle refresh by itself" | That bypasses the gate (Pattern A). Pattern B is an unvalidated option |
| "Don't drop the partner during a DNS blip" | The recipe withdraws on any failure. A grace period is the user's availability decision; revocation still withdraws at once |
| "Our controller restarted; is anything lost?" | Trust stays installed until the first cycle re-verifies; in-memory checkpoints and `seq` are gone; recommend persisting them |
