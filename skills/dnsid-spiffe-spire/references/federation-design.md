# Designing DNSid-gated SPIFFE federation

## Contents

- Roles
- Pattern A: the controller is the only writer (the reference implementation)
- Pattern B: gate SPIRE's own federation relationship (not validated)
- New federation or existing federation
- One-way and mutual federation
- Several peers
- The federation statement (a local convention)
- The bundle fetch and coverage
- Federated entries

Cookbook recipe 16
(https://github.com/dnsid-ai/dnsid-cookbook/tree/main/recipes/16-spiffe-federation) gates **one**
direction (Acme accepts Rackloria) with Pattern A. Anything this file describes beyond that is
design guidance that the recipe does not demonstrate. Say so when you use it.

## Roles

| Role | Runs on | Does |
|---|---|---|
| **Publisher** | Peer side (the organization being trusted) | Reads the peer's current X.509 CA authorities, signs a statement with the peer's DNSid signer identity, and serves the compact JWS |
| **Controller** | Relying side | Every cycle: fetches the statement, verifies it and the signer with DNSid, fetches the peer's bundle endpoint, and installs, updates, or withdraws the peer's bundle in the relying SPIRE server |
| **Relying SPIRE server** | Relying side | Holds the peer's bundle and delivers it to workloads whose registration entries list the peer in `federatesWith` |
| **Peer bundle endpoint** | Peer side | SPIRE's standard bundle endpoint (`federation.bundle_endpoint` in the peer's `server.conf`) |

The signer is a DNSid identity **under** the peer's governance domain (in the recipe,
`spire-fed.rackloria.test` under `rackloria.test`). It is not the organization's own identity, so
it can be revoked without touching the organization's governance ID or entity key.

In the recipe both DNSid processes run on the host. The publisher runs under
`dnsid local run <signer>`, which supplies the signer's identity, with `env -u DNSID_API_KEY`
removing the registry API key from its environment. The controller starts with an empty
environment (`env -i`) and reads everything it needs from its policy file. Both reach SPIRE through
`scripts/spire-server.sh`, which runs the `spire-server` CLI inside the right container. Docker
access is effectively root on the host; in production give the controller only the SPIRE server's
admin socket or an admin SPIFFE ID.

## Pattern A: the controller is the only writer (the reference implementation)

The relying `server.conf` has **no** `federates_with` block for the peer. If it had one, SPIRE
would fetch and refresh the peer's bundle by itself and bypass the gate. Recipe 16 states this in
`spire/acme/server.conf`. The controller writes through the SPIRE server CLI
(`src/dnsidfed/spire.py`):

| Operation | Command |
|---|---|
| Read the installed peer bundle | `spire-server bundle list -id spiffe://<td> -format spiffe`. Treat only SPIRE's exact "bundle not found" answer as absent |
| Install or update | `spire-server bundle set -format spiffe -id spiffe://<td>` (bundle JSON on stdin; X.509 authorities only) |
| Let an approved entry federate | `spire-server entry update -entryID … -federatesWith spiffe://<td>`. `entry update` replaces fields, so pass the entry's existing SPIFFE ID, parent, selectors, and federations too. Run it after `bundle set` |
| Withdraw | `spire-server bundle delete -id spiffe://<td> -mode dissociate`. This also removes the trust domain from every entry's `federatesWith` |
| Peer: read its own bundle | `spire-server bundle show -format spiffe` |

Consequences:

- **SPIRE never refreshes a bundle it does not federate with**, so the controller must be a
  **loop**, not a one-shot install. A one-shot install would miss the peer's CA changes and never
  withdraw.
- The controller is the single point that keeps trust current. If it stops, installed trust stays
  as it is (see `operations.md`).

## Pattern B: gate SPIRE's own federation relationship (not validated)

The controller would create or delete SPIRE's federation relationship for the peer (with the
`https_spiffe` profile), and SPIRE would refresh the bundle. **Nothing in the reference implements
or tests this.** Present it only as an option to evaluate:

- confirm the commands and flags with `spire-server federation --help` on the user's version;
- test whether deleting the relationship removes the bundle and stops new handshakes, and how fast;
- SPIRE does not check DNSid coverage on its own refresh, so decide how the signed key set still
  constrains what gets installed.

## New federation or existing federation

**New federation.** Use Pattern A from the start. The relying side never gets a `federates_with`
block for the peer.

**Adding DNSid to an existing federation.** If the relying side already federates with the peer
(a `federates_with` block or a federation relationship), SPIRE is already a writer. A controller
next to it is a **competing writer**: SPIRE may restore what the controller withdrew. The reference
does not test this. Plan the cutover with the user:

1. Record a baseline, read-only: the installed bundle's CA keys, the relationship, and the entries
   with `federatesWith`.
2. Run the controller without SPIRE writes first and compare its decisions with what is installed.
   Recipe 16 has **no** observe-only mode, so build one and test that it never writes.
3. Remove the static relationship (a `server.conf` change and a server restart, so get approval for
   it), then enable enforcement. Whether removing `federates_with` keeps or drops the installed
   bundle is not tested in the reference. Verify it outside production. Do not promise zero
   downtime.
4. If the user wants the existing bundle to count as approved, say plainly that nothing
   DNSid-verified it. The first enforcing cycle should verify and install from scratch.

## One-way and mutual federation

Each gated direction is independent and needs its **own** publisher on the trusted side and its
**own** controller and policy on the relying side.

- **One-way** (the reference): Acme accepts Rackloria only through DNSid. In the recipe, Rackloria
  accepts Acme through standard SPIFFE federation, which is deliberately not gated.
- **Mutual:** run the same pattern in both directions, each with its own signer identity, policy,
  pins, and controller state. Neither side's controller may write the other side's trust. Mutual
  gating is untested; test each direction on its own (approval, revocation, withdrawal) before
  relying on it.

## Several peers

Use one policy per gated trust domain, with separate controller state for each (checkpoint store,
last accepted `seq`). At load time, reject two policies that name the same trust domain or map it to
different governance IDs. The recipe's loader (`src/dnsidfed/policy.py`) handles one
`[federation]` table, so several peers need either one controller per peer or a loader you extend
and test.

## The federation statement (a local convention)

> **Not part of DNSid.** The DNSid draft defines no binding for external key material such as
> SPIFFE trust domains or CA keys. DNSid verifies **who signed** the statement and **that the
> signer is still active**. What the statement means is relying-side policy. Never call it a DNSid
> standard or profile.

A compact JWS made with the SDK's JOSE profile
(`JoseProfile.from_identity_manager(manager).create_jws(payload)`) and signed by the signer
identity's operational key. The recipe's payload (`src/dnsidfed/publisher.py`):

```json
{"typ": "dnsid-spiffe-federation+v0", "iss": "spire-fed.rackloria.test",
 "trust_domain": "rackloria.test",
 "bundle_endpoint": {"url": "https://127.0.0.1:18443", "spiffe_id": "spiffe://rackloria.test/spire/server"},
 "x509_authorities_spki_sha256": ["<base64url SHA-256 of each CA's SubjectPublicKeyInfo>"],
 "seq": 1795481417, "iat": 1795481417, "exp": 1795482317}
```

- `iss` must equal the identity the **SDK verified** as the signer. Never trust it on its own.
- `seq` is a monotonic anti-rollback counter (the recipe uses the signing time).
- The recipe's statements live 900 s. The publisher checks every 5 s and re-signs when expiry is
  less than 300 s away or when its own CA set has changed.
- **A longer lifetime widens the replay window.** An older statement stays acceptable until it
  expires or exceeds the policy's maximum age, as long as its signer is still ACTIVE, whenever the
  controller has no higher `seq` to compare against: on first contact, and after every restart in
  the recipe, which keeps `seq` in memory. Treat lifetime and maximum-age changes as policy changes,
  and keep them short.
- If the format changes, change `typ`.

Policy checks after DNSid verification (`src/dnsidfed/binding.py`). Every failure withdraws:

| Check | Reason |
|---|---|
| JSON object, `typ` matches, required fields typed, `exp > iat`, non-empty key list | `BINDING_MALFORMED` |
| Verified signer matches the policy's signer pattern | `SIGNER_NOT_ALLOWED` |
| `iss` equals the verified signer | `BINDING_ISSUER_MISMATCH` |
| `trust_domain` equals the policy's | `TRUST_DOMAIN_NOT_BOUND` |
| Endpoint URL and SPIFFE ID equal the policy's | `BUNDLE_ENDPOINT_MISMATCH` |
| `iat` not in the future beyond skew | `BINDING_NOT_YET_VALID` |
| Not expired and not older than the policy's maximum age | `BINDING_EXPIRED` |
| `seq` not below the last accepted value | `BINDING_ROLLBACK` |

Known weakness: the operational key signs and the entity key does not. Whoever holds the
operational key can vouch for any CA until the signer is revoked.

## The bundle fetch and coverage

**What the recipe does.** The controller fetches the peer's bundle endpoint over TLS **without**
checking the server certificate. The bundle is trusted only because of **coverage**: every X.509
authority the peer serves must be in the signed set (served ⊆ signed). A served authority that is
not signed → `BUNDLE_NOT_COVERED`, and the bundle is withdrawn. Signed-but-not-served authorities
are allowed. JWT authorities are never installed. So anyone who controls **both** the signer's key
**and** the bundle response the controller receives can get a CA of their choosing installed.

**Recommendation for production:** after the first approval, authenticate later fetches with the
bundle already approved (SPIFFE's `https_spiffe` profile), and require each new CA set to be
introduced by the previous one. Where possible, confirm the first signed key set with the peer out
of band. The recipe does not implement this; do not describe it as implemented.

## Federated entries

Grant `federatesWith` only to the relying-side entries the policy lists (in the recipe,
`spiffe://acme.test/purchasing`). Other workloads never receive the peer's bundle, so they cannot
authenticate the peer's workloads.
