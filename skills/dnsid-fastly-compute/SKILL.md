---
name: dnsid-fastly-compute
description: >-
  Build, configure, test, deploy and tear down a DNSid verifier on Fastly Compute that lets only approved DNSid agents
  reach an API. The Compute program verifies RFC 9421 signed requests, the signer's DNSid identity, a per-route
  governance allowlist (trustedEntities), non-revocation in the DNSid transparency log and evidence freshness, fetches
  every piece of evidence through dynamic backends bound to addresses it validated, and fails closed with 403. Use
  when a user wants agent identity checks at the Fastly edge, asks about DNSid on Fastly Compute, RFC 9421
  verification in Compute JavaScript, or protecting an origin behind Fastly from unverified agents.
license: Apache-2.0
compatibility: >-
  Requires Node.js ^22.23.4 or ^24.22.1, npm, git, Terraform 1.7+, curl, OpenSSL (not LibreSSL) and the DNSid SDK
  @dnsid-ai/* 0.37.x with @fastly/js-compute 4.2.0. Deploying needs the Fastly CLI, the user's `fastly auth login` and
  a non-trial Fastly account with Compute, Key Value Store, Secret Store and dynamic backends (Fastly Support enables
  them). Local tests need no account; builds and tests need network access.
metadata:
  version: "0.1.14"
  integration-version: "0.1.0"
  dnsid-sdk: "0.37.0"
  js-compute: "4.2.0"
  reference-repository: "https://github.com/dnsid-ai/dnsid-cookbook/tree/main/recipes/35-fastly-compute"
---

# DNSid verification at the Fastly edge (Compute)

This skill guides you, a coding agent, in building a **DNSid verifier on Fastly Compute** in the user's environment from
the `35-fastly-compute` recipe of the DNSid cookbook (the reference implementation). The user's Fastly account, domains,
origin, identities and policy are their own; nothing here assumes the environment the reference was built in.

**Evidence status of the reference implementation (skill 0.1.14, integration 0.1.0):**

- **Verified locally** (no account): 295 unit tests and 40 tests of the built Compute programs in Viceroy,
  including recorded public log evidence (a stream bundle, and a full scan of the partners log) verified through the
  unmodified SDK, and Terraform's own test of `infra/` against a mock provider.
- **Verified on Fastly:** the latest run (2026-11-23, commit `424a395`) deployed from nothing, ran the readiness check
  without a signed request (and once by hand with a signed request, allowed, and one signed for an unserved `Host`,
  refused `signature_invalid`), passed all 30 live cases, allowed a disposable agent, refused it `revoked` after a portal revoke without redeploy, and left nothing
  after the ownership-checked teardown; 2026-11-22 (commit `6ea3531`) did the same. On 2026-11-19, an earlier commit ran `--dry-run` and `--update` twice with a
  real change (a key pin added, then removed). A revoked agent whose record is later withdrawn is refused
  `identity_not_found` (step 2).
- **Measured on Fastly, and a limitation:** an allowed verification uses about 410 ms of CPU by Fastly's stats
  (2026-11-19), against the 50 ms Fastly documents for one execution. Those requests succeeded on the test account;
  behavior under an enforced 50 ms limit was not tested. Tell the user before they approve a deploy (steps 5 and 9).
- **Not verified on Fastly:** staged updates, `--rollback`, `--no-staging` and the automatic revert (built 2026-11-24,
  stand-in tools and a fake Fastly API only), a deploy from nothing as it now runs (drafts only, its first versions
  activated through the API; changed 2026-11-24, after the run of `424a395`), `scripts/deploy.sh --record`, the scripts' refusals and a failed apply, the readiness
  check's failure on records it can't read and its wait for late ones, `--rotate-origin-secret` and `--record-signed-in-account` (stand-in tools only), a forced full scan and a forced CPU overrun on Fastly, and
  any time from revocation to denial. In the user's environment every live case is **PENDING** until it has run there.
- **Open:** replay within the 300 s window is accepted; checkpoint history is rebuilt for every request; dynamic
  backends need Fastly Support. Tell the user (step 9).

## Scope of the reference implementation (read before planning)

| Supported | Not implemented: stop and design with the user |
|---|---|
| A new Compute service on its own `edgecompute.app` name, in front of **Demo Bank**, the sample origin it deploys | **The user's own API**, wherever it is served: [references/own-api.md](references/own-api.md) |
| **GET and HEAD** without content | Methods with bodies (verifying `Content-Digest` needs design and tests) |
| Per-route governance policy in a Config Store | Replay protection |
| A non-trial account with dynamic backends | Trial accounts (10 backend requests can't hold a verification); no dynamic backends |
| Agents on DNSid's production and partners logs | Identities on another log (refused by design; adding a log is a trust decision) |

If the request falls in the right-hand column, say so plainly and agree on a design before writing code or deploying.

## Two locations

- **Reference repository**: a clone of the cookbook, recipe `recipes/35-fastly-compute`. Every command below runs
  **inside that recipe directory**, in a fresh shell each (nothing relies on a variable set earlier). It ships
  `scripts/inspect-identity.mjs` and `scripts/sign-request.mjs`; its `README.md` and `docs/security-model.md` document
  the setup, security model, and limitations. If the
  user points you at a fork, use that and say which.
- **Skill directory** (`<skill-directory>`): this folder. Its `scripts/` holds copies of the recipe's
  `inspect-identity.mjs`, `sign-request.mjs` and `bound-fetch.mjs`, and one helper of
  its own, `check-policy.mjs`. Run them from the recipe directory too.

## Prerequisites (check before starting)

| Need | How to check |
|---|---|
| Node.js `^22.23.4 \|\| ^24.22.1`, npm, git | The Node check below |
| curl, tar, OpenSSL (not LibreSSL), Terraform 1.7+ | `openssl version` prints `OpenSSL …` (macOS's system one is LibreSSL: with the user's approval, `brew install openssl@3` and put it first on the PATH); `terraform version` |
| Network access | `npm ci`, the first build (the Wasm optimizer), Viceroy, Terraform's providers, and DNS over HTTPS for step 2 |
| The Fastly CLI and the user's login (steps 5 to 8) | `fastly version`; the user installs it and runs `fastly auth login` themselves. Never ask for a token in the conversation, never print `fastly auth token` |
| For steps 6 and 7: the user's agent (its domain), its private key file as the Partner Preview Portal exports it, and a second, ACTIVE identity (its domain only) | Ask; never read the key file into the conversation. Without them, the allowed case is PENDING |
| A non-trial account whose plan includes Compute, Key Value Store and Secret Store, with dynamic backends | Ask; `scripts/deploy.sh` checks the stores before creating anything, and the rest on the deployed verifier (then tears a deploy from nothing down) |
| The governance IDs to trust, and an agent domain per organization | Ask; inspect each (step 2) |

**The Node check** (exit 0 `in range`, or exit 1 `OUT OF RANGE`):

```sh
node -e 'const [a, b, c] = process.versions.node.split(".").map(Number); const ok = (a === 22 && b * 1000 + c >= 23004) + (a === 24 && b * 1000 + c >= 22001) > 0; console.log(process.version, ok ? "in range" : "OUT OF RANGE"); process.exit(ok ? 0 : 1)'
```

Out of range, look for an installed in-range version first (`nvm ls`, `fnm list`); only with the user's approval install
one (24.22.1 or later). Each command runs in a fresh shell, so don't rely on `nvm use` or `fnm use`: find that
version's `bin` directory once (`fnm exec --using <version> -- node -p 'require("path").dirname(process.execPath)'`, or
`dirname "$(nvm which <version>)"` after sourcing nvm), then begin every command with `export PATH="<that bin>:$PATH";`
(a bare `PATH=… cd … && npm …` reaches only `cd`) and run the check the same way. These forms weren't run by the
maintainers. Never change system packages or shell configuration without asking.

## Guardrails (non-negotiable)

1. **A trusted governance list per route, never empty.** Never configure or suggest "allow any ACTIVE identity".
2. **Fail closed.** Every error, timeout or unsupported request is the verifier's 403 with `Cache-Control: no-store`.
   Never forward from a `catch`, before the decision or after the deadline.
3. **Only validated destinations.** Every evidence fetch goes through the transport (HTTPS on 443 to a DNS name, every
   resolved address public, the dynamic backend's `target` the validated address). Never add a fetch without a
   backend, remove `enforceExplicitBackends()`, or let the deployed build list private hosts or extra CAs.
4. **Never claim guarantees the code doesn't implement.** If you change the transport, re-check each of its five
   guarantees against its test.
5. **Never weaken verification to make a test pass.** Don't raise the 300 s limits, skip `verifyNonRevocation`, accept
   non-ACTIVE states, widen the log allowlist, or stub the SDK in the deployed program. The one permitted test change
   is an agreed own-API design's ([own-api.md](references/own-api.md), step 5) in `infra/tests/deployment.tftest.hcl`.
6. **Never fabricate results.** A 403 is never evidence that an allowed request works.
7. **Protect secrets.** Never print, log or commit the Fastly token, the origin secret, the evidence token, private
   keys, `Signature` values or signed requests.
8. **Approval gates.** Get explicit approval *at the time* before deploying, updating or tearing down; changing a
   service, store or domain; asking Fastly Support for features; pushing or publishing; deleting anything you didn't
   create. Show the resources, the cost model and the plan first (step 5).
9. **Assume nothing about the environment.** Never reuse the reference's fixture names (`.test`, `.example`, the
   sandbox identity) as real configuration, and never put a `.invalid` name in a list meant to admit agents (a list of
   `.invalid` names only is how a route refuses everyone). If the user's names are placeholders, keep them marked in the
   plan, ask for the real ones, and deploy nothing until they are given; `check-policy.mjs` lists them under `warnings`.
10. **Never import the user's real services into this recipe's Terraform state.** A failed deploy from nothing destroys
    everything in it; teardown refuses such a state, and an agent must not work around that refusal.

## Workflow

### 1. Understand the target architecture

Read [references/architecture.md](references/architecture.md), [references/fastly-constraints.md](references/fastly-constraints.md)
and [references/evidence-transport.md](references/evidence-transport.md). Confirm with the user: the API to protect,
that callers need only GET and HEAD, the organizations to trust per route, and whether their agents have DNSid
identities. Ask where the API is served (a Fastly VCL service, a Fastly Compute service, outside Fastly) and in which
account. Anything but Demo Bank is design work: follow [references/own-api.md](references/own-api.md) before any edit.

### 2. Get the reference and inspect identities

```sh
git clone https://github.com/dnsid-ai/dnsid-cookbook
cd dnsid-cookbook/recipes/35-fastly-compute && npm ci --no-audit --no-fund && node scripts/build.mjs
```

Don't run `npm audit fix`: it rewrites the tested lockfile (`--force` downgrades `@fastly/js-compute` to 3.36.0). The
advisories are in its own dependencies: tell the user.

For each caller, verify it read-only and read off its governance, entity-key thumbprint, DNSSEC state, status, logged
state, completeness and evidence age:

```sh
node scripts/inspect-identity.mjs <agent-domain>
node scripts/inspect-identity.mjs <agent-domain> --trust '<trusted.<route> value>'   # as that route would judge it
```

It exits non-zero with the verifier's reason: `identity_not_found` (nothing published), `revoked` or `not_active`,
`untrusted_governance` (a `--trust` that doesn't admit it), `log_not_allowed`. A revoked agent doesn't stay `revoked`:
its record can be withdrawn later, and it is then `identity_not_found` (seen two days after a revocation), still
refused but no longer evidence of revocation. `dnssec: UNSIGNED` is accepted but not validated. A pin the user gives: compare it with the inspected `entity_key_thumbprint`, and if they differ tell the user
before any deploy (that route would refuse the agent); a pin changes when the organization rotates its key.

### 3. Configure

The policy is the Config Store's ([references/configuration.md](references/configuration.md)): `routes`,
`trusted.<route>`, `host`, `origin_host`.

- **Whom to trust is an explicit choice.** `DNSID_TRUSTED_GOVERNANCE` fills `trusted.accounts`; unset, it is
  `dnsid-sandbox.io`, every agent registered in the sandbox, for Demo Bank only: with another origin it must be given
  (`check-policy.mjs` exits 1, `deploy.sh` refuses). DNSid shows who an agent is; which agents an API admits is its
  owner's choice. Put the value in the plan; use the user's own governance IDs unless they choose the sandbox for a test.
- **Routes:** Demo Bank answers only `/accounts` and `/internal`. Renaming or removing either isn't supported (the
  record, the readiness checks, the live tests and Demo Bank use both); another route belongs to an own-API design.
- **`/internal`** ships refusing everyone (`restricted.dnsid-edge.invalid`): keep it so. The live denial case
  (EDGE-04) needs the agent refused there; `check-policy.mjs` reports a rename or an admitting `/internal`.

After every edit, and before steps 4 and 5, with the value to deploy:

```sh
DNSID_TRUSTED_GOVERNANCE='<ids>' node <skill-directory>/scripts/check-policy.mjs
```

It runs the recipe's policy loader on the entries `infra/main.tf` will write, resolved as Terraform would, and checks
the `origin` backend and `local.origin_host`. Exit 0 prints each route, `refuses_everyone`,
`deploy_input_feeds` and `warnings`; exit 1 lists the `problems`. Its tests (`node --test
<skill-directory>/scripts/check-policy.test.mjs`) carry the reference's blocks, so they pass in an edited copy; one
reads the recipe's own `infra/main.tf`, and fails if the policy can no longer be found there.

Then validate the Terraform, with no login and nothing created (the providers go to one folder, reused by every
validate: tell the user it is there):

```sh
d="${XDG_CACHE_HOME:-$HOME/.cache}/dnsid-fastly-compute/tf-validate"; TF_DATA_DIR="$d" terraform -chdir=infra init -backend=false -input=false > /dev/null && TF_DATA_DIR="$d" terraform -chdir=infra validate
```

### 4. Test locally

```sh
scripts/test-local.sh
```

All tests must pass. It took 3 min 20 s to a little over 7 min where measured, with long silent stretches (installs, Wasm
builds): give it a command timeout of ten minutes. With LibreSSL as `openssl` it fails in the unit stage without
naming openssl ([references/troubleshooting.md](references/troubleshooting.md)). It runs the recipe's own fixtures: **nothing local
exercises the user's routes or a changed origin**, so a pass is no proof of them. It caches Viceroy under
`${XDG_CACHE_HOME:-~/.cache}/dnsid-fastly-compute/` and leaves `dnsid-viceroy-*` folders of throwaway test keys in the
temporary directory: tell the user. [references/testing.md](references/testing.md) says what each suite proves.

### 5. Deploy (approval gate)

Read [references/deployment.md](references/deployment.md). Check that nothing is deployed in the state directory
(its first command). Present the resources (two Compute services, two `edgecompute.app` domains, a Config Store with
the agreed entries, a Secret Store, Demo Bank's KV Store), the cost model (Fastly bills by the account's plan and
usage, denied requests included), the CPU limitation (above: ask whether Fastly holds their account to 50 ms of CPU
per execution) and, with the user's login, the dry run's plan:

```sh
DNSID_TRUSTED_GOVERNANCE='<ids>' scripts/deploy.sh --dry-run
```

The dry run creates nothing in the account, but it uses the token, writes the state directory and, with only
`FASTLY_API_TOKEN`, installs the pinned Fastly CLI there: say so first. Under the plan it prints one `== policy` line
per Config Store entry it will write (the routes, whom `/accounts` and `/internal` will trust; the two host names
only as `(known after apply)`): show the user those lines. Wait for explicit approval, then the user runs (or approves
you running) the same without `--dry-run`. It prints the same lines before it creates anything, stops if the
account lacks a product, dynamic backends or a non-trial plan, and tears a deploy from nothing down before it stops.

### 6. Sign and send one request

```sh
node scripts/sign-request.mjs --agent <agent-domain> --key-file <key file> --url <endpoint>/<route>
```

`<endpoint>` is `endpoint` in `deploy.json` (`https://` included); `<route>` is `accounts` as shipped. It signs with the
recipe's `scripts/lib/sign.mjs`, sends once, follows no redirect, and prints the status and the verifier's headers;
never the key or the signature.
Sign the exact URL that is sent.

### 7. Test live

Only with Demo Bank as the origin (the live tests read its records):

```sh
DEPLOY_OUT=~/.dnsid-fastly-compute/state/deploy.json MODE=live DNSID_AGENT_ID=<agent> DNSID_AGENT_KEY_FILE=<key file> OTHER_AGENT_ID=<another agent> LIVE_OUT=./live-out scripts/test-live.sh
```

Every case must PASS, and the report must say the positive controls were recorded. The cases are in
[references/acceptance-tests.md](references/acceptance-tests.md). `live-out/` holds agent names and hostnames; the
recipe's `.gitignore` ignores it. `MODE=revoked` (signing as a revoked agent) passes only while that agent is still
refused as `revoked`: once its record is withdrawn it is `identity_not_found`, and the case fails and says so.

### 8. Change policy later, or tear down (approval gates)

- **Change policy:** never a plain re-run (it refuses). `DNSID_TRUSTED_GOVERNANCE='<ids>' scripts/deploy.sh --dry-run
  --update`, shown to the user, then the same without `--dry-run`, with approval and with `DNSID_AGENT_ID` and
  `DNSID_AGENT_KEY_FILE` set (an ACTIVE agent the new list admits; it is required): same hostnames, the new verifier
  staged and checked before it serves, checked again on production and reverted by itself if that fails, the policy
  written to the slot that isn't serving, a new evidence token (the origin secret kept; `--update
  --rotate-origin-secret` writes a new one, and Demo Bank may refuse allowed requests until it has spread), nothing
  torn down on failure. `scripts/deploy.sh --rollback`, with approval, returns to the versions before. Never
  `--no-staging` without the user's approval: the new version then serves before it is checked. Staged updates are
  tested locally only (2026-11-24); say so. Unset inputs keep their deployed values; every entry is
  said kept or changed before the apply. The record is unconfirmed until every check passes; `scripts/deploy.sh
  --record` rebuilds it read-only. An entry edited in Fastly is put back. A rewritten secret takes some tens of
  seconds to reach the edge: the script waits for the new evidence token before its last check. Re-run step 7.
  A change with real values, to try an update: pin a governance to its key (`<governance>#<entity_key_thumbprint>`
  from step 2), then remove the pin. Placeholder names stay refused (guardrail 9).
- **Tear down:** `scripts/teardown.sh --dry-run` (what would be destroyed; with a login it also runs the checks on
  Fastly), shown to the user, then `scripts/teardown.sh` with approval. It refuses, destroying nothing, if the state
  holds anything the recipe didn't make (printing the commands that resolve it), or if Fastly doesn't show it to be this
  deployment in the account it was made in (it says what didn't match; never work around it); otherwise it destroys everything in the state, checks the account for
  anything left with the suffix, and removes the record. Nothing of the deployment is left in the account, but the
  state directory stays on the user's machine ([references/deployment.md](references/deployment.md) lists what is in
  it): tell the user, who may delete it; don't delete it yourself.

### 9. Report the result

Map the evidence to EDGE-01 to EDGE-10 and the additions ([references/acceptance-tests.md](references/acceptance-tests.md));
the recipe's `README.md` summarizes each item's status. Don't claim PASS without evidence.
Always state:

- **Replay:** captured requests can be replayed within the 300 s signature window.
- **Checkpoint history** is rebuilt for every request: rollback protection rests on the witness and the 300 s limit.
- **Revocation timing:** the evidence-age limit doesn't bound the time from revocation to denial.
- **Trust in Cloudflare's DoH resolver** for DNS answers and DNSSEC status; sandbox zones are unsigned.
- **Caching:** DNS answers and key documents follow their publishers' `Cache-Control`: a withdrawn key stays usable at
  a Fastly location until its copy expires. Status and log evidence are never cached.
- **Capacity:** 200 dynamic backends in use at once per service; under saturation, late verifications are refused.
- **CPU:** about 410 ms per allowed verification by Fastly's stats, against its documented 50 ms per execution: the
  requests succeeded on the reference's test account; behavior under an enforced 50 ms limit was not tested. `scripts/test-perf.sh` against
  the user's deployment gives their figure ([references/testing.md](references/testing.md)); its `cpu-time` case fails.
- **Live cases** stay PENDING in the user's deployment until run there.
