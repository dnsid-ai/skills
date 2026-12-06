# Lifecycle and freshness: what is and isn't guaranteed

From SDK 0.37.0's source (read 2026-11-17), the recipe's code, and its live runs on 2026-11-17 and 2026-11-18.

## Checks on every allowed request

1. Identity verification (`verifyDomain`, inside the signature check) re-fetches the agent's **registry status**: the
   SDK's identity cache re-checks status on every verification of a cached identity (`statusCheckInterval` 0) and
   evicts an identity whose status isn't active. REVOKED or RETIRED status is `StatusNotActive` → `NOT_ACTIVE`.
2. `identity.verifyNonRevocation(new Date())`: the agent's lifecycle history against the DNSid-managed C2SP logs. The
   logged state must be `ACTIVE`. SDK 0.37.0 reports a revocation the log proves (even while the status still says
   ACTIVE) as a `LogError` "domain <d> is REVOKED" / "was revoked"; the recipe maps exactly those to `NOT_ACTIVE`, any
   other `LogError` to `IDENTITY_UNVERIFIED` or `LIFECYCLE_UNVERIFIED`.
3. The SDK's own checkpoint age: managed-log checkpoints are capped at ten minutes old.
4. The recipe's check: the evidence's `freshnessTime` must be valid, at most 5 s in the future, and no older than
   `lifecycle.maxEvidenceAgeMs` (`DNSID_MAX_EVIDENCE_AGE_MS`, 300,000 ms by default) → otherwise `EVIDENCE_STALE`.

## Guarantee

An ALLOW means the signer's status was active and its logged history showed ACTIVE as of evidence no older than the
evidence age limit, at the time of the request. What is kept between requests: architecture.md, "Caches and revocation".

**Don't tell users revocation takes effect within 300 s, or within any time.** A revoked agent is refused once
DNSid's status document or log shows the revocation, on every instance, with no redeploy; how long that takes end to
end depends on DNSid's registry, status caching and log, which this recipe doesn't control.

Recorded on the reference (one deployment each, no redeploy between): a disposable agent revoked in the portal was
refused `NOT_ACTIVE` (2026-11-17, three times 2026-11-18); shown allowed first on two 2026-11-18 deployments; the last only refused it again. No run recorded the
revocation time, so **no time to denial is established**. The 2026-11-17 report's "after 3s (1 request(s))" is
only its stated interval between checks.

## Unresolved: checkpoint persistence

The SDK's rollback and fork detection compares new checkpoints with previously trusted ones, kept **in memory per
instance**: lost when an instance starts, not shared between instances or regions. After a new instance starts,
protection against a rolled-back or forked log rests on the witness quorum and freshness. Production needs durable
storage. **Tell the user; don't claim rollback resistance across instances.**
