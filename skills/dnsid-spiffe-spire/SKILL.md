---
name: dnsid-spiffe-spire
description: >-
  DNSid adds a verification layer to SPIFFE/SPIRE federation: which
  accountable organization stands behind a federation identity, and whether
  it remains valid over time. This skill guides building a controller that
  verifies DNSid identity and a signed federation statement before
  installing a peer's SPIFFE trust bundle, re-verifies it every cycle, and
  withdraws the bundle when verification fails. DNSid verifies identity;
  SPIFFE authenticates workloads with mTLS; applications keep control of
  authorization. Use this skill whenever the user wants to gate SPIFFE or
  SPIRE federation on DNSid, control which organizations may federate with
  their SPIRE deployment, add DNSid to an existing federation, or withdraw a
  partner's trust domain on revocation. Also use it when they ask how DNSid
  relates to SPIFFE, SPIRE, workload mTLS, or authorization, even if they do
  not say "federation". Use dnsid-sdk for general SDK code and dnsid-cli for
  DNSid Local. Reference implementation: DNSid cookbook recipe 16.
---

# DNSid-gated SPIFFE federation

SPIFFE/SPIRE provides workload identities and mutual TLS across trust domains. It leaves
**whether to trust another trust domain, and the organization behind it,** to each operator.
DNSid supplies that evidence: the peer signs a short federation statement with a DNSid identity,
and the relying side checks which organization governs that identity and whether it is still
active. The relying side then decides whether its SPIRE server holds the peer's trust bundle.

**DNSid verifies identity and supporting trust evidence. SPIFFE authenticates workloads.
Applications retain control over authorization.**

## Four decisions, four places

| Decision | Question | Made by |
|---|---|---|
| **DNSid identity verification** | Who signed the federation statement, which organization governs that signer, and is it still active? | The DNSid SDK, called by the relying side's controller |
| **Federation trust** | Should the relying SPIRE server hold the peer's bundle right now? | The controller, from the relying organization's own policy |
| **Workload authentication** | Is this peer really `spiffe://<peer>/<workload>`? | SPIRE and mTLS, unchanged |
| **Authorization** | May this workload call this API? | Each application's own policy, for example an allow-list of SPIFFE IDs |

DNSid never sees workload traffic. Keep the four separate in code, logs, and test assertions, and
say which one failed.

## Choose the path

| The user wants to… | Do this | Reference |
|---|---|---|
| Federate with a new partner, gated by DNSid | A publisher on the peer side; a controller as the **only writer** of the peer's bundle on the relying side | Recipe 16 (one direction) |
| Add DNSid to a federation that already exists | Baseline first, run the controller without writes, then an approved cutover. SPIRE and the controller must never both write the bundle | `references/federation-design.md`. Not in the recipe |
| Gate both directions (mutual) | The same pattern twice, with independent policy, pins, and state | Design guidance. Untested |
| Federate with several partners | One policy and separate controller state per trust domain | Design guidance. The recipe loads one policy |
| Let SPIRE refresh the peer bundle itself | Pattern B (gate SPIRE's federation relationship). Present it as an option to evaluate | Not validated |
| Only mTLS inside one trust domain | DNSid is not needed. Use SPIRE alone | — |

## How the pattern works

- **Publisher (peer side).** Reads the peer's own current X.509 CA keys, signs a statement naming
  its trust domain, bundle endpoint, and the SHA-256 of each CA key with a dedicated DNSid
  **signer** identity, and serves the compact JWS. It needs that signer's signing credentials and
  nothing else.
- **Controller (relying side).** A long-running loop. Each cycle it fetches the statement, verifies
  it with DNSid, checks it against local policy, fetches the peer's bundle, and requires every
  served CA key to be signed. Then it installs the bundle, or withdraws it if anything failed. It
  needs only **public verification inputs** (DNS, the registry's TLS root, the pinned entity key,
  the log trust policy) plus admin access to the relying SPIRE server. It needs no DNSid signing
  or registry credentials.
- **Relying SPIRE server.** Has **no** `federates_with` for the gated peer, so the controller is the
  only thing that writes the peer's bundle.

`references/verification-and-decisions.md` has the cycle and the SDK calls.
`references/federation-design.md` has the statement format, policy checks, and the SPIRE commands.

## Reference implementation

DNSid cookbook recipe 16, DNSid-verified SPIFFE/SPIRE federation:
https://github.com/dnsid-ai/dnsid-cookbook/tree/main/recipes/16-spiffe-federation

Acme (`acme.test`) accepts Rackloria (`rackloria.test`) only while a statement signed by an active,
pinned Rackloria DNSid identity verifies. SPIRE runs in Docker Compose. The controller and the
publisher run as host processes against the recipe's own DNSid local registry. Three acts: no
trust; DNSid-verified ALLOW; signer revoked and trust withdrawn. Point the user at its files
instead of copying them:

| Concern | File in the recipe |
|---|---|
| Policy (the relying side's decision record) | `config/federation-policy.template.toml`, `src/dnsidfed/policy.py` |
| DNSid verification and reason names | `src/dnsidfed/verify.py` |
| The cycle, decisions, `/healthz` | `src/dnsidfed/controller.py` |
| Statement checks, bundle fetch, coverage | `src/dnsidfed/binding.py` |
| Signing and serving the statement | `src/dnsidfed/publisher.py` |
| SPIRE admin calls | `src/dnsidfed/spire.py`, `scripts/spire-server.sh` |
| Capturing the entity-key pin and log policy from public inputs | `scripts/pin.py` |
| Setup and cleanup | `scripts/bootstrap.sh`, `scripts/clean.sh` |
| The three acts as assertions | `verify/verify.sh` |
| Every way a cycle can fail | `tests/test_controller.py` |

Tell the user before they run it:

- It needs Docker, `make`, `curl`, `dig`, the `dnsid` CLI, and `uv`, plus fixed host ports,
  including **443**. Only one DNSid local registry can hold port 443, so a running shared DNSid Local
  must be stopped first.
- `make bootstrap` always starts over. It removes only this recipe's previous Compose project
  (`recipe16-spiffe`), `.dnsid-local/`, and `.state/`, then issues a **new** signer. It refuses to
  touch a Compose project that another checkout owns. `make verify` runs the offline tests, a fresh
  bootstrap, and the three acts with assertions, so it can be repeated. `make clean` removes only
  what the recipe created.
- The new signer on every bootstrap makes the demo repeatable after Act 3 revokes it. It is not a
  signer lifecycle to copy.

## Rules

Follow these even if the user asks for a shortcut. If a request conflicts with one, explain the
risk and stop for an explicit decision.

1. **Pin the peer explicitly.** Map each gated trust domain to exactly one governance ID and at
   least one entity-key thumbprint (`TrustedEntity`), set by the relying party, with the signer
   pattern beneath that governance ID. Never derive the mapping from the statement or the record.
   A pin captured from a live registry is trust on first use. In production, confirm it with the
   peer out of band.
2. **Configure log trust. Never discover it.** The C2SP log policy comes from configuration
   (`DNSID_LOG_POLICY_URL` on DNSid Local, out-of-band anchors in production). Never take it from
   the record's `lr=` or from anything the log serves.
3. **Fresh verification objects every cycle, one shared checkpoint store.** Build a new log
   registry and `IdentityManager` for each cycle, with `status_check_interval=timedelta(0)`, and
   require `verify_log_evidence(...).logged_state == "ACTIVE"`. Pass the same checkpoint store to
   every one. This integration deliberately differs from the general dnsid-sdk guidance to reuse
   one registry and manager. For periodic revocation gating, the controller builds fresh
   verification objects each cycle so that no lifecycle answer comes from a cache. It shares one
   checkpoint store across them, so a log that is rolled back or forked between cycles is still
   detected. In the recipe that store is in memory and lasts only as long as the controller
   process; production deployments should persist it. See `references/verification-and-decisions.md`.
4. **Fail closed.** Any failed check, error, or unexpected exception withdraws the peer's bundle on
   that cycle. Nothing reaches ALLOW without a complete verification. Report what SPIRE actually
   did: a refused delete is `WITHDRAW_FAILED`, not `WITHDRAWN`. The recipe has no grace period. If
   the user wants one for transient outages, treat it as their explicit availability decision: a
   revoked or otherwise definitively rejected signer still withdraws at once, and a grace period
   never installs or changes trust material.
5. **Install only signed, served CA keys.** Every X.509 authority the peer serves must be in the
   signed set, or nothing is installed. Never install JWT authorities; the statement does not cover
   them.
6. **The controller is the only writer of a gated peer's bundle.** No `federates_with` for that
   peer on the relying SPIRE server: SPIRE would refresh around the gate.
7. **Withdrawal stops new handshakes only.** Established TLS sessions continue until the
   application closes them. Never claim that revocation disconnects the peer; offer connection
   policy if the user needs that.
8. **Never replace a revoked signer automatically.** Revoke only the federation signer, never the
   organization's own identity, and only with explicit approval. Issuing a replacement signer is a
   separate, deliberate decision.
9. **Minimize credentials, and say what that does not do.** The controller gets no DNSid signing or
   registry credentials. The publisher gets its signing credentials but not the registry API key.
   Processes under the same OS user can still read each other's files, so that is credential
   minimization, not isolation. Never print, log, or commit private keys, API keys, SPIRE join
   tokens, or state that holds them.
10. **Keep the model out of the trust path.** Pins, verification, signing, and bundle writes are
    code and configuration. A model may summarize a decision, never make one.
11. **Never weaken verification to pass a test, and never overclaim.** Do not stretch freshness or
    statement lifetime, skip the log check, or reuse a verifier across cycles. Keep implemented
    behavior and production recommendations apart. State unvalidated behavior as unvalidated: live
    fork or rollback detection, CA rotation, DNSid key rotation, mutual gating, several peers,
    Pattern B.

## Workflow

1. **Classify.** New or existing federation? Which directions? How many peers? Which relying
   workloads may federate? What poll interval and alerting? Read `references/federation-design.md`.
2. **Write the policy** as the relying organization's decision record: trust domain, governance ID,
   entity-key pins, signer pattern, statement and bundle endpoints, federated entries, and
   verification settings. Reject a bad policy at load time.
3. **Peer side: publish the statement** with
   `JoseProfile.from_identity_manager(manager).create_jws(payload)`. Re-sign before expiry and when
   the CA set changes.
4. **Relying side: the controller loop.** Read `references/verification-and-decisions.md` before
   writing the verifier.
5. **Operate.** Revocation, restart and shutdown behavior, CA rotation, and the production
   recommendations are in `references/operations.md`.
6. **Test and report** with `references/security-and-testing.md`: unit tests first, live tests only
   with approval and throwaway signer identities, and the disclosures it lists.

## What not to build

- A controller next to a static `federates_with` for the same peer: two writers, and the gate is
  bypassed.
- A one-shot installer instead of a loop: it misses the peer's CA changes and never withdraws.
- Federation that trusts "any ACTIVE DNSid identity": without pins, any organization could claim the
  trust domain.
- A verifier that keeps one `IdentityManager` alive across cycles, or a new checkpoint store per
  cycle.
- An error path that leaves trust installed, or a "withdrawn" message SPIRE did not confirm.
- Withdrawal described as disconnecting the peer, or DNSid described as replacing SPIRE or
  authorization.
- Production hardening (durable state, authenticated bundle fetches, grace periods) described as
  something the recipe already does.

## Sources

- Cookbook recipe 16: https://github.com/dnsid-ai/dnsid-cookbook/tree/main/recipes/16-spiffe-federation
- DNSid documentation: https://docs.dnsid.ai
- Python SDK (the recipe pins `v0.36.0`): https://github.com/dnsid-ai/dnsid-py
- The dnsid skill (protocol and lifecycle), dnsid-sdk (verification code), and dnsid-cli (DNSid
  Local).

When this skill and the live recipe, docs, or installed tools disagree, the recipe, docs, and
tools win. Recheck SDK names against the version the user pins.
