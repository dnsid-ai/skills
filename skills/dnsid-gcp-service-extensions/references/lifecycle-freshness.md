# Lifecycle and freshness: what is and isn't guaranteed

These facts are from the recipe's verifier on SDK 0.37.0 (`src/identity.ts`, `src/lifecycle.ts`) and its live tests of
2026-11-14, 2026-11-16, 2026-11-18, 2026-11-19 and 2026-11-22.

## Checks on every allowed request

1. **Identity stage:** the SDK verifies the signer's signed `_dnsid` record, its accountable-entity and operational
   keys, and its **status document**, fetched on every verification (`statusCheckInterval: 0`, never cached). A state
   other than ACTIVE is refused `identity_inactive`.
2. **Lifecycle stage:** `VerifiedDomain.verifyNonRevocation()` reads the identity's history in its C2SP log, against a
   checkpoint the trusted witnesses cosigned. The logged state must be ACTIVE (another known state is
   `identity_inactive`; a log that can't establish it is `lifecycle_not_established`).
3. **The recipe's own checks** on the evidence the SDK returns: it is for the identity's log reference; its last
   applied event lies within the complete prefix; a completeness mode is named; the checkpoint is that log's, with
   the matching tree size; and `freshnessTime` (the independently verified witness time, never an event time) is a
   valid date at most **5 s ahead** and at most **300 s old**. Anything absent or malformed is refused
   `lifecycle_evidence_invalid` or `lifecycle_evidence_stale`.

All of it runs within the request's 2,500 ms budget; past it, or if DNS, a key set, the status document or the log
can't be read, the request is refused.

`DNSID_LOG_EVIDENCE=full-scan` makes every log read a complete raw scan checked against the witnessed root (the SDK's
own fallback; slower, never weaker). Only the live tests' timing case sets it.

## What is reused between requests

A per-process cache holds `_dnsid` TXT answers and key documents only, for at most their TTL and the identity's
evidence expiry; a hit saves fetches, not checks. Status documents and log resources are always fetched. The trusted
checkpoint store is also per process, **in memory**: it is lost when an instance restarts and isn't shared between
instances.

## Guarantee

An allow means the signer's status document said ACTIVE when fetched, and its log history showed ACTIVE as of a
checkpoint the trusted witnesses cosigned within the last 300 s.

**Don't tell users that revocation takes effect within 300 s, or within any time.** That limit bounds the evidence's
age only. The first refusal after a revocation depends on the registry updating the status document, the hosted status
document's cache (observed `max-age=300`), and the log integrating the event and the witnesses cosigning it. The
integration controls none of those.

The one live observation, never a guarantee and with no propagation bound, is in `SKILL.md` (Evidence status).

## Telling a revocation from other refusals

`identity_inactive` is also the answer for a RETIRED identity, and `identity_invalid` or `lifecycle_not_established`
also answer a tampered or unreachable log. identity_inactive requires the independently read status document to report
REVOKED. identity_invalid or lifecycle_not_established requires authenticated log history ending in REVOKED. These codes
alone do not establish revocation; RETIRED in either source fails the check. The recipe's
`node scripts/live/request.ts status <agent>` reads the status document independently of the edge (with a deployment);
[../scripts/inspect-identity.sh](../scripts/inspect-identity.sh) asks both sources, with no deployment needed (for a
revoked agent, with `DNSID_TRUSTED_GOVERNANCE` set).

**What that check shows for an agent revoked in the Partner Preview Portal** (seen on 2026-11-19; the same two
sources `MODE=revoked` and `request.ts revoked` read):

- the status line reads `status document REVOKED (read at <time>)`: this is what identifies the revocation, and the
  verifier's refusal for such an agent is `identity_inactive`;
- the log line reads `log history not read (the identity could not be resolved to its log: its key set
  https://<agent>/.well-known/jwks.json could not be fetched (HTTPError: unexpected HTTP status 410); the SDK reads the
  log only for an identity whose keys it has)`. It comes within a second or two and is not a failure of the check: the
  portal's revocation stops serving the agent's key set, and the SDK reads an identity's log only after its keys. So
  the log line never reads `REVOKED` for such an agent, and `MODE=revoked` reports `status=REVOKED log=unknown`.

The log line reads `log history REVOKED (<reason>) since <time>, <n> event(s)` only when the agent's keys are still
served and its log already holds the revocation: the case in which the verifier's own log read refuses first
(`identity_invalid` or `lifecycle_not_established`). That path has run on offline test identities only, never live.
Until recipe 0.1.1 the log read for a revoked agent waited out its 30 s limit and reported only `no answer within
30000 ms`; the cause was the same missing key set.

## Limitation: checkpoint persistence

The SDK's rollback and fork detection compares new checkpoints with the store of trusted ones. Because that store is in
memory per instance, after a restart protection against a rolled-back or forked log relies on the witness quorum and
the freshness limit. **Tell the user about this. Don't claim rollback resistance across restarts.**
