# Lifecycle, operations, and production

## Contents

- Revocation and withdrawal
- Established TLS sessions
- Controller stop, crash, and restart
- Withdrawing trust on purpose
- When SPIRE does not carry out a decision
- The peer's CA rotation (not validated)
- Signer and DNSid key rotation (not exercised)
- Bootstrap and cleanup
- Before production: recommendations

Sections describe what recipe 16 does. Anything marked **Recommendation** is production guidance
the recipe does not implement.

## Revocation and withdrawal

When the signer identity is revoked, the next cycle's fresh verification fails and the controller
withdraws the bundle. Detection is poll-based. Under normal operating conditions, detection latency
depends on the time until the next polling cycle, the verification duration, and SPIRE's
propagation of the resulting trust change.

Any one lifecycle signal is enough to withdraw. The log evidence is required for every ALLOW, but
withdrawal does not wait for the log to record the revocation.

From the recipe's README, one run on macOS with a 5 s poll interval. These are **measurements, not
bounds**:

| From the revoke call | Elapsed |
|---|---|
| Registry reports `REVOKED` | 0.1 s |
| Controller decides `DENY WITHDRAWN DNSID_TLS_ERROR` (the signer's key set answered HTTP 410) | 4.5 s |
| First new cross-domain handshake refused | 8.2 s |

Measure these in the user's environment. Revoke only the federation signer, never the
organization's own identity. **Revocation is permanent**: get explicit approval each time.

## Established TLS sessions

**Withdrawing the bundle does not end established TLS sessions.** SPIFFE trust is checked when a
connection is made. In recipe 16, a connection opened before revocation kept working afterwards,
while new cross-domain handshakes failed and the relying side's internal mTLS was unaffected.

If sessions must end, that is **connection policy**, added and tested separately: a maximum
connection lifetime on servers and proxies, or applications that re-authenticate or close
connections to a trust domain that has left the bundle set. Never describe withdrawal as
disconnecting the peer.

## Controller stop, crash, and restart

- **Withdrawal is something the controller does.** If it stops, for any reason, the last installed
  bundle stays in the relying SPIRE server. SPIRE federated bundles have no expiry. The recipe
  tested this: with the controller killed after approval, the signer revoked, and 20 s of waiting,
  new cross-domain handshakes still succeeded. The recipe does not withdraw on shutdown either.
- **A restarted controller re-verifies on its first cycle**, and withdraws if verification fails.
  The exposure is the downtime plus one cycle.
- **A restart forgets state.** The trusted checkpoints and the last accepted `seq` are held in
  memory, so after a restart a log rollback across the restart is not detected, and an older valid
  statement can be accepted again within its validity window
  (`references/verification-and-decisions.md`).
- **Health:** `GET /healthz` returns 503 when no cycle has finished recently or SPIRE did not carry
  out the last decision. Watch it from outside.

## Withdrawing trust on purpose

- **The supported path is revoking the federation signer while the controller runs**, as in the
  recipe's Act 3 (`dnsid revoke`, an administrative action that needs explicit approval). The next
  cycle's verification fails and the controller withdraws; later cycles keep denying.
- **Do not remove the last entity-key pin to force a withdrawal.** The recipe's policy loader
  rejects an empty `entity_key_thumbprints` list, and the policy is loaded at startup, before any
  cycle. A controller restarted with that policy fails to start, and a controller that is not
  running cannot withdraw trust that is already installed.
- **A manual `spire-server bundle delete` is not enough on its own** while the signer still
  verifies: the next cycle finds the bundle absent and installs it again.
- The recipe's "What to try next" shows a rejection with a pin that does not match (one character
  changed, one cycle with `--once`). That demonstrates `GOVERNANCE_NOT_APPROVED`; it is an
  exercise, not an operating procedure. After any withdrawal, confirm in SPIRE that the bundle is
  gone.

## When SPIRE does not carry out a decision

- `WITHDRAW_FAILED`: SPIRE refused the delete or could not be reached. Trust may still be in place.
  The next cycle tries again.
- `APPLY_FAILED`: SPIRE did not take the verified bundle. The controller deletes whatever SPIRE
  holds rather than leave an older bundle in place.
- A timeout of the host-side SPIRE command does not prove the operation inside the container was
  cancelled; it could still complete. Each later cycle re-reads what SPIRE holds and corrects it,
  but that is not guaranteed to succeed. This is a limitation of the implementation, not something
  observed in a run.

## The peer's CA rotation (not validated)

The publisher signs the CA keys in its own bundle, and re-signs when that set changes. Coverage
allows signed-but-not-yet-served authorities. The controller withdraws on any served authority that
is not yet signed. So if the peer's bundle endpoint serves a new CA before the publisher has
re-signed (the publisher checks every 5 s), a controller cycle in that gap decides
`BUNDLE_NOT_COVERED` and withdraws until a later cycle sees a covering statement. **Recipe 16 does
not exercise rotation**; this follows from the code and from maintainer review. Test rotation in the
user's environment before relying on it, and check whether their SPIRE version serves prepared
authorities. Do not present a rotation scheme as established until it has been tested.

## Signer and DNSid key rotation (not exercised)

- **Signer rotation:** `signer_pattern` may match more than one signer, so a new signer can overlap
  the old one. **Never replace a revoked signer automatically:** revocation is a decision someone
  made, and replacing it should be one too.
- **Entity-key rotation:** a new entity key no longer matches the pin → `GOVERNANCE_NOT_APPROVED`,
  which withdraws. `TrustedEntity` accepts several thumbprints, so confirm the new thumbprint out of
  band and add it **before** the peer rotates, then remove the old one. Each policy change needs
  approval.
- **Operational-key rotation:** a statement signed just before rotation may fail until the publisher
  re-signs. Test the outcome before relying on it.

## Bootstrap and cleanup

The recipe's `make bootstrap` is a deliberate demo reset. It removes only its own previous Compose
project, local registry state, and `.state/`, refuses to act on a Compose project another checkout
owns, then issues a fresh signer and captures the entity-key pin and log policy from the local
registry. `make clean` removes only what the recipe created. Keep the same rule in any automation
you write: never stop, recreate, or delete resources you cannot attribute to this deployment.
Do not copy the reset itself into production; production signers and pins change only by
deliberate, approved steps.

## Before production: recommendations

None of these is built into the recipe. Recommend them in proportion to the user's deployment, and
do not claim them. The recipe's README ("Ready for production") has the full list.

**Security properties**

- Establish the entity-key pin and the log trust policy out of band, with recorded provenance.
- Persist the trusted-checkpoint store and the last accepted `seq` across restarts. Treat their
  loss as an incident.
- After the first approval, authenticate bundle fetches with the approved bundle (`https_spiffe`),
  and require each new CA set to be introduced by the previous one.
- Run the publisher and the controller under separate security principals. Keep the signing key in
  a KMS or HSM. Restrict registry administration credentials and where they are stored.
- Give the controller only the relying SPIRE server's admin socket or an admin SPIFFE ID, never
  general Docker or host access. Never expose the admin socket on the network.

**Availability trade-offs (the user decides)**

- Immediate withdrawal on any failure is the safe default, at the cost of withdrawing during a
  brief outage of the publisher, DNS, or the registry. A bounded grace period for transient errors
  trades some safety for availability. If the user chooses one, a definitive rejection such as
  revocation must still withdraw at once, and the grace period must never install or change trust
  material. A diagnostic such as `DNSID_TLS_ERROR` is not enough on its own to classify a failure
  as a transient outage: a revoked signer can produce it (on DNSid Local its key set answers HTTP
  410). The grace policy must tell confirmed revocation apart from genuinely transient failures
  using authoritative evidence, such as the registry's status for the signer and the log's
  lifecycle record, and withdraw when it cannot tell.
- A stopped controller withdraws nothing. Run it supervised, and alert on `/healthz`,
  `WITHDRAW_FAILED`, and `APPLY_FAILED`.
- Decide whether established connections need a maximum lifetime.

**Operational hardening**

- Plan and test CA rotation and signer rotation before they are needed.
- Reconcile against actual SPIRE state after ambiguous administrative outcomes.
- Ship decisions and their evidence to durable, tamper-evident storage.
- The policy is loaded at startup. Confirm a change reached the running controller, and re-run the
  positive and negative tests after every policy or SDK change.
