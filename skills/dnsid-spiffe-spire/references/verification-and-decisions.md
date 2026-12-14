# DNSid verification and the ALLOW / DENY decision

## Contents

- The cycle
- DNSid verification, with SDK names
- Fresh verification objects, one shared checkpoint store
- Log trust policy, freshness, and skew
- Reasons
- Decisions report what SPIRE did
- Statement sequence
- Evidence and liveness

Names below were checked against the DNSid Python SDK **0.36.0** (the version recipe 16 pins).
Recheck them for any other SDK version or language. The dnsid-sdk skill covers general SDK usage.

## The cycle

One cycle every poll interval (the recipe uses 5 s; `Controller.cycle` in
`src/dnsidfed/controller.py`). Nothing is written to SPIRE until every step passes, and any failure
withdraws:

1. Fetch the signed statement (bounded size and time). Failure → `BINDING_UNAVAILABLE`.
2. **[DNSid]** Verify the JWS: the signer's record, its signature by the pinned entity key, the
   signer's keys, and its live status.
3. **[DNSid]** Verify fresh, witness-cosigned C2SP log evidence that the signer is ACTIVE.
4. **[Policy]** The verified signer matches the signer pattern. The statement names the right trust
   domain and bundle endpoint, is within its validity window, and its `seq` is not older than one
   already accepted.
5. **[Policy]** Fetch the peer's bundle (bounded) and require every served X.509 CA key to be in the
   signed set.
6. **Apply:** `bundle set`, then `federatesWith` on the policy's entries only. Record the decision.

## DNSid verification, with SDK names

The shape of `verify_binding` in `src/dnsidfed/verify.py`:

```python
registry = create_c2sp_tlog_verification_registry(C2spTlogVerificationOptions(
    policy_document=log_policy,                 # pinned bytes, read from configuration
    transport_config=transport,
    trusted_checkpoint_store=store,             # the ONE store shared by every cycle
    checkpoint_freshness_ms=int(policy.checkpoint_freshness_s * 1000),
    max_clock_skew_ms=int(policy.clock_skew_s * 1000),
))
manager = IdentityManager.for_verification(
    IdentityManagerDependencies(log_registry=registry),
    verification=VerificationConfig(
        status_check_interval=timedelta(0),     # ask the status service on every call
        trusted_entities=[TrustedEntity(policy.governance_id, list(policy.entity_key_thumbprints))],
    ),
    transport=transport,
)
with manager:
    payload, vd = JoseProfile(resolver=manager).verify_jws(jws)   # who signed it
    ev = manager.verify_log_evidence(vd)                          # lifecycle, from the log
    # require ev.logged_state == "ACTIVE"; re-check vd.record.gi against the policy
```

- `TrustedEntity` rejects a different organization, or a different entity key under the same
  governance ID (`COUNTERPARTY_NOT_ACCEPTED`). The recipe re-checks `gi` as defence in depth.
- `verify_jws` covers the status service. Treat `verify_log_evidence` as required for accepting
  another organization's CA, not as optional.
- Take the signer's name from what the SDK verified (`vd.domain`), never from the payload.
- The recipe also rejects a witness time in the future beyond the clock skew (`EVIDENCE_STALE`).

## Fresh verification objects, one shared checkpoint store

The two kinds of SDK state are handled in opposite ways, on purpose:

- **Lifecycle answers are never reused.** Build a new log registry **and** a new `IdentityManager`
  for every cycle, and close it after use. In SDK 0.36.0, a C2SP log reader caches each identity's
  verified history and reuses it until that evidence expires or its checkpoint is older than
  `checkpoint_freshness_ms` (`dnsid/c2sp_tlog/reader.py`, `_cached_history`). A long-lived reader
  could therefore report a revoked signer as active for up to the freshness window. Each cycle
  costs one full verification, so size the poll interval with that in mind.
- **Trusted checkpoints are always reused.** Create **one** `CheckpointStore` per controller and pass
  it to every fresh registry. A log that is rolled back or forked between cycles is then rejected
  (`LOG_INCONSISTENT`) instead of being trusted again on first contact. A new store per cycle would
  silently throw that protection away.

How this fits the dnsid-sdk skill: its advice to reuse one registry and one manager is right for
request-path verification, where the cache is the point. A controller whose only job is to notice
revocation each cycle trades that cache for fresh lifecycle evidence, and keeps the one piece of
state that protects against log rollback. Do not apply this exception elsewhere.

**What the recipe implements:** the SDK's `InMemoryCheckpointStore`, created once per controller
process. It lasts only as long as the process. After a restart the controller trusts the first
checkpoint it sees again, so a rollback that happens across a restart goes unnoticed. The first
checkpoint for each log is always trusted on first use.

**Recommendation for production:** persist the store, protect it like the policy and pins, and
treat its loss as an incident rather than re-creating it silently. The dnsid-sdk skill
(`references/log-trust-and-keys.md`, "Durability and freshness") says the same.

## Log trust policy, freshness, and skew

- **Configured, never discovered.** On DNSid Local, read the policy from `DNSID_LOG_POLICY_URL` and
  pin it (the recipe does this once, at bootstrap, in `scripts/pin.py`). Never derive it from the
  record's `lr=` or from anything the log provides. In production, get the log keys, witness keys,
  and quorum out of band.
- Set `checkpoint_freshness_ms` explicitly (the recipe's 300 s is a local example) and pass the
  controller's clock skew as `max_clock_skew_ms`.
- A local log with a single witness demonstrates the mechanism. It is not Internet-scale
  transparency. Say so.

## Reasons

Every reason leads to the same action: withdraw. The name tells the person reading the log which
check failed. The recipe's names (`verify.py`, `binding.py`, `controller.py`):

| Stage | Reasons |
|---|---|
| Fetch the statement | `BINDING_UNAVAILABLE` |
| DNSid verification | `GOVERNANCE_NOT_APPROVED`, `IDENTITY_NOT_ACTIVE`, `IDENTITY_NOT_FOUND`, `BINDING_SIGNATURE_INVALID`, `LOG_INCONSISTENT`, `EVIDENCE_STALE`, otherwise `DNSID_<SDK code>`; an unexpected exception is `VERIFICATION_ERROR` |
| Statement policy | `SIGNER_NOT_ALLOWED`, `BINDING_MALFORMED`, `BINDING_ISSUER_MISMATCH`, `TRUST_DOMAIN_NOT_BOUND`, `BUNDLE_ENDPOINT_MISMATCH`, `BINDING_NOT_YET_VALID`, `BINDING_EXPIRED`, `BINDING_ROLLBACK` |
| Peer bundle | `BUNDLE_UNAVAILABLE`, `BUNDLE_INVALID`, `BUNDLE_NOT_COVERED` |
| Anything else | `CONTROLLER_ERROR` |

Map SDK errors from their structured fields (`code`, `category`, `agent_state`) and otherwise keep
the SDK's own code. Never guess a lifecycle state from an HTTP error. On DNSid Local a revoked
signer's key set answers HTTP 410, so verification usually fails first as `DNSID_TLS_ERROR`, before
the status and log checks. Check the registry's status separately if you need to show `REVOKED`.
Because every reason withdraws, a renamed or new SDK error can change a log line but never the
outcome. Re-run the mapping tests on every SDK upgrade.

## Decisions report what SPIRE did

| Decision | Action | Meaning |
|---|---|---|
| ALLOW | `INSTALLED` / `UPDATED` | Every check passed and SPIRE now holds the verified bundle |
| ALLOW | `UNCHANGED` | The CA keys SPIRE held already match the verified set; nothing written |
| ALLOW | `APPLY_FAILED` | SPIRE did not take the verified bundle; the controller then deletes whatever SPIRE holds rather than leave an older bundle in place. Unhealthy; retried next cycle |
| DENY | `WITHDRAWN` | A check failed and SPIRE confirmed the delete (bundle and every `federatesWith` for the peer) |
| DENY | `NONE` | A check failed and there was nothing to withdraw |
| DENY | `WITHDRAW_FAILED` | A check failed but SPIRE refused or was unreachable. **Trust may still be in place.** Unhealthy; retried next cycle |

Recognize "absent" only from SPIRE's exact "bundle not found" answer, so an unreachable SPIRE is
never mistaken for "nothing to withdraw". Keep the DNSid result separate from the controller's
decision: a policy check that fails after DNSid succeeded is not a DNSid failure.

## Statement sequence

The controller remembers the highest accepted `seq` and rejects an older statement
(`BINDING_ROLLBACK`). In the recipe that value is held in memory. After a restart, an older,
otherwise valid statement can be accepted again while it is still within its validity window (up
to 15 minutes in the recipe), for example one that still covers a CA the peer has since retired.
**Recommendation for production:** persist statement-sequence state across restarts, and keep
statement lifetimes short.

## Evidence and liveness

- **Evidence.** Record, for each decision: signer, `gi`, the record-signing entity-key thumbprint,
  registry and logged state, checkpoint size, evidence age, the statement's `seq` and signed key
  set, and the action SPIRE took. The recipe prints each decision as JSON and keeps the last 20 at
  `GET /status`. **Recommendation:** ship decisions to durable, tamper-evident storage. Never
  describe an ALLOW as DNSSEC-validated unless it was (DNSid Local is not).
- **Liveness.** A running process is not active enforcement. The recipe's `GET /healthz` returns 503
  when no cycle has finished within 3 × poll interval + 30 s, or when SPIRE did not carry out the
  last decision. Monitor it from outside the controller.
