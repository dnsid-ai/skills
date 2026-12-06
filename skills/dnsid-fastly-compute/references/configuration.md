# Configuration

Reference for the Config Store policy and fixed constants in `recipes/35-fastly-compute`. The user's own API is
[own-api.md](own-api.md), not here.

## Config Store `dnsid_edge_config` (the link name the program opens)

| Key | Value | Notes |
|---|---|---|
| `host` | the verifier's own hostname | requests for any other `Host` are refused |
| `origin_host` | the origin's hostname | the origin request's URL; the `origin` backend's four host fields must match it |
| `routes` | comma-separated route names, each matching `^[a-z0-9][a-z0-9-]{0,62}$` | route `accounts` protects `/accounts` and below. One path segment: `/v1/accounts` or the root path `/` can't be one. Any other name makes every request `config_unavailable`; a path outside every route is `no_route`, never forwarded |
| `trusted.<route>` | comma-separated governance IDs | each may pin entity keys: `example.com#<thumbprint>\|<thumbprint>` (RFC 7638, SHA-256, canonical base64url; case-sensitive). At most one `#` per entry, and no governance ID twice: either is `config_unavailable` |

A missing or malformed entry is `config_unavailable`, never an open route. The quick start writes
`routes = accounts,internal`, `trusted.accounts = DNSID_TRUSTED_GOVERNANCE` and
`trusted.internal = restricted.dnsid-edge.invalid` (`infra/main.tf`, the `policy` map in its `locals`, which both policy slots' Config Stores are written from):

- `DNSID_TRUSTED_GOVERNANCE` unset is `dnsid-sandbox.io`: every agent registered in the DNSid sandbox, not only the
  user's. `scripts/deploy.sh` says so before it creates anything; the plan shown to the user states the value, and
  the `== policy` lines under it state every entry (the routes, both routes' trust), from nothing too.
- It reaches only `trusted.accounts`. `scripts/deploy.sh` checks it with the recipe's policy loader before it creates
  anything. Renaming or removing `/accounts` or `/internal` isn't supported: `deploy.json`, the readiness checks, the
  live tests and Demo Bank use both (`check-policy.mjs` reports a rename as a problem). Demo Bank answers no other
  route: another route belongs to an own-API design ([own-api.md](own-api.md)).
- `trusted.internal` stays `.invalid` names only (`refuses_everyone`): the live denial case EDGE-04 needs the agent
  refused there, and `check-policy.mjs` reports a `/internal` that admits agents.
- Terraform manages the entries (`manage_entries = true`): editing one in Fastly isn't supported. An update keeps the
  serving slot as Fastly serves it (and says the entries differ), writes Terraform's values to the other slot and
  serves that one; meanwhile the deployment record (and the demo's preflight) no longer match.

**What `check-policy.mjs` shows.** Its `entries` are the values the Config Store will hold, resolved as Terraform would
(the input cleaned as `infra/policy.tf` does, the `edgecompute.app` names with a placeholder suffix): read those, not
the `infra/main.tf` lines, which are expressions.

## Changing policy on a running deployment

From the recipe directory; it changes a live service, so approval first, then re-run the live tests. One supported way,
which keeps the deployment and its record together (run against Fastly on 2026-11-19, before updates were staged: a
pin added, then removed). An update needs the readiness agent (`DNSID_AGENT_ID`, `DNSID_AGENT_KEY_FILE`: SKILL.md step
8) and refuses without one; the dry run doesn't. It is staged, checked and reverted by itself
([deployment.md](deployment.md)): tested locally only.

```sh
DNSID_TRUSTED_GOVERNANCE='<ids>' scripts/deploy.sh --dry-run --update   # show the user the plan
DNSID_TRUSTED_GOVERNANCE='<ids>' DNSID_AGENT_ID='<readiness agent>' DNSID_AGENT_KEY_FILE='<its key file>' scripts/deploy.sh --update   # with approval
```

Same state, suffix and hostnames; a new package version (builds aren't reproducible, below) and a new evidence token; the
origin secret is kept unless `--rotate-origin-secret` is given (Demo Bank may refuse allowed requests with
`origin_secret_invalid` until the new value reaches every location). Unset, `DNSID_TRUSTED_GOVERNANCE` and `TF_VAR_restricted_governance` (`/internal`) keep their deployed
values (refused when the state can't be read); each Config Store entry is printed `kept` or `CHANGED` before the saved
plan is applied. The record is unconfirmed from the first change and rewritten after each step, so a failure (nothing
torn down) leaves it true; `scripts/deploy.sh --record` rebuilds it from the state, read-only. A rewritten
secret reaches the edge some tens of seconds after it is written (2026-11-19: the verifier still refused the new
evidence token about 20 s after the write, and accepted it within a minute); the script waits for it before its last
check. Whether the origin secret is briefly out of step between the verifier and Demo Bank in that time wasn't observed.

**Builds aren't reproducible.** Two builds of unchanged source give the same JavaScript bundle but a different Wasm and
package (the Compute runtime's pre-initialized snapshot differs from build to build; observed 2026-11-18). So any plan
after a rebuild shows the services' `package` changing, and every `--update` uploads a new version. That is expected;
anything else changing in the plan (a store, a domain, a backend you didn't edit) is a reason to stop.

## Secret Store `dnsid_edge_secrets` (linked to both services)

| Key | Written by | Used by |
|---|---|---|
| `origin_secret` | deploy.sh (32 random bytes, hex, on stdin) | the verifier adds it as `X-Origin-Auth`; Demo Bank requires it |
| `evidence_token` | deploy.sh | Demo Bank's `/__evidence` (the live tests' read-back) and the verifier's prerequisite self-check |

## Build profiles

`src/verifier/profile.deployed.js` is the only profile ever packaged: HTTPS inbound only, no private hosts, port 443, no
extra CA. `scripts/build.mjs --profile local` (tests only) accepts plain HTTP inbound and takes `--private-hosts`,
`--evidence-port` and `--local-ca` for the Viceroy world. A unit test fails if the deployed profile loosens.

## Fixed in code (src/verifier/limits.js)

Signature window 300 s with 30 s skew; evidence 300 s old / 5 s ahead; budget 2,500 ms; 24 backend requests; 4 dynamic
backends; size caps; the allowed logs; the DoH resolver. Changing any is a reviewed code change, not configuration.
