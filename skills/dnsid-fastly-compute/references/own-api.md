# The user's own API

The one page for putting an API of the user's behind the verifier. As shipped, the reference protects **Demo Bank**, the
sample origin it deploys; every case of the user's own API is design work to agree with the user before any edit or
deploy. Follow the procedure in order.

## Why it is design work

The verifier forwards a verified request with the origin secret in `X-Origin-Auth`, and Demo Bank refuses anything
without it. That is what stops callers from going around the verifier. After step 4's edits the verifier sends that
header, with the secret Demo Bank accepts, to the user's API on every allowed request: the API receives it and may log
it (a credential, in its logs), but can't check it as the recipe stands. `scripts/deploy.sh` makes a
random `origin_secret` on a deploy from nothing (an update keeps it, unless `--rotate-origin-secret`), writes it only to the deployment's Secret Store and never shows or saves it; only a
Compute service linked to that store reads it. Until the user's API refuses calls that didn't come through the verifier, it stays
callable at its own address, and the verifier protects only its own hostname.

## The procedure

1. **Ask the deciding questions**, and write the answers into the plan:
   - Where is the API served: a Fastly VCL service, a Fastly Compute service, or outside Fastly? If on Fastly, in the
     account the verifier will be deployed to, or another?
   - Its hostname, the first path segment of each part to protect, and for each part, which organizations may read it.
     A part nobody may read gets no admitting list (step 4).
   - How it authenticates and authorizes callers today. That stays: DNSid says who the agent is, not what it may do.
2. **Say which case it is** (the checklists below) and that it is design work. Agree the design with the user, item by
   item, before any edit. If a name is still a placeholder (a design's `orders-origin.example.net`), keep it marked as
   one and deploy nothing until the real one is given (SKILL.md, guardrail 9).
3. **Never import the user's real service into this recipe's Terraform state.** `scripts/teardown.sh` destroys
   everything in that state, and so does a failed deploy from nothing; the user's service would go with it.
4. **Make the edits** in `infra/main.tf`, once the design says how the API refuses calls around the verifier. The
   policy's entries are the `policy` map in its `locals` (both policy slots are written from it):
   - the `origin_host` entry (`"origin_host"      = local.origin_host`) becomes the API's hostname, and so do the `origin`
     backend's `address`, `ssl_cert_hostname`, `ssl_sni_hostname` and `override_host` (TLS on 443), all five together;
   - **not** `local.origin_host` itself: it is Demo Bank's own domain, and `deploy.json`'s evidence URL and bypass
     targets are built from it, so the live tests would send the evidence token to the user's API;
   - `routes` (keeping `accounts` and `internal`, which now forward to the API too: `/accounts` admits what
     `DNSID_TRUSTED_GOVERNANCE` names, which must be given: with another origin `check-policy.mjs` exits 1 and
     `scripts/deploy.sh` refuses when it is unset, on every run, since the sandbox default is Demo Bank's only. DNSid
     shows who an agent is; which agents the API admits is its owner's choice, so ask the user. `/internal` keeps
     refusing everyone) and one
     quoted entry per admitting route:
     `"trusted.<route>" = "<id>,<id>#<thumbprint>"`;
   - a part **nobody may read**: leave it out of `routes`, so it answers `no_route`; or, to show it as refused by policy,
     give it a list of `.invalid` names only, as the shipped `/internal` does (`"trusted.suppliers" =
     "nobody.dnsid-edge.invalid"`), which `check-policy.mjs` reports under `refuses_everyone`.
5. **Check them**: `check-policy.mjs` and `terraform validate` (SKILL.md step 3). Then `infra/tests/deployment.tftest.hcl`
   fails, because it pins the reference's entries and its origin. In its `quick_start` run's expected `entries` map,
   change only the keys the design changed (`routes`, the new `trusted.<route>` entries, `origin_host` and the origin
   assertion's host); `trusted.accounts` stays the test's own input (`DNSid-Sandbox.io#…,other.example`). Nothing else
   changes (guardrail 5). Run it alone: `node --test tests/unit/infra-policy.test.mjs`.
6. **Say what isn't tested.** Nothing local exercises the user's routes or the new origin backend after these edits:
   `scripts/test-local.sh` runs the recipe's own fixtures, so SKILL.md step 4 passing is no proof of them. The live tests read
   Demo Bank's records, so against another origin they can't run as they are: the allowed case stays PENDING.
7. **Deploy only with approval**, after the design's steps for the API itself are done or scheduled (SKILL.md step 5).

## Design checklist: a Fastly VCL service

- **Which host the verifier forwards to:** the VCL service's hostname (its VCL logic, caching and access rules keep
  running behind the verifier) or the origin host behind it (they are skipped). That host goes into step 4's edits.
- **The paths around the verifier:** the VCL hostname stays open until it is closed, and so does the origin host if it
  answers callers directly. Which is closed, how, and when callers move to the verifier's name.
- **How the VCL service or the origin checks a secret:** VCL can't read the recipe's Secret Store. A secret the user
  manages, set in the verifier's store and where the VCL service or the origin can read it, or mutual TLS from Fastly:
  the reference implements and tests neither.

## Design checklist: a Compute service in the same account

- **The secret-store link, how and when.** The user's service needs a resource link named `dnsid_edge_secrets` to the
  deployment's Secret Store (`TF_DATA_DIR="${STATE_DIR:-$HOME/.dnsid-fastly-compute/state}/.terraform" terraform
  -chdir=infra output -raw secret_store_id`), on a new
  version of their service, activated, and code that refuses a request whose `X-Origin-Auth` isn't `origin_secret`
  (`src/demo-bank/bank.js` does it, in constant time). The store is new for every deployment from nothing, so the link
  must be made again after every teardown and deploy; `--update` keeps the store and the value, and only
  `--update --rotate-origin-secret` writes a new one, so the service must read it per request. Made with the user's own tooling, never this state (procedure, step 3). None of this is
  implemented or tested in the reference.
- **The window before the API checks.** Until the link and the check are active, the verifier forwards verified
  requests to an API that doesn't check yet, and the API's own address stays open. Agree the order: deploy the
  verifier, link and activate, then move callers to the verifier's name.
- **Teardown.** `scripts/teardown.sh` deletes the Secret Store. With the user's service still linked to it, that is
  untested: expect the store's deletion to fail or the user's service to lose its secret. Remove the outside link
  first, with the user's approval, and plan what the API does without the verifier.

## Design checklist: any other origin (another account, outside Fastly)

- **The access control:** the origin secret can never be given to it (above). Mutual TLS from Fastly, a secret the user
  manages, or a private network path: each is a change to the recipe with its own tests, not configuration.
- **The open address:** the API stays callable around the verifier until that control is in place.

## Common to every case

- **`scripts/deploy.sh --update` rewrites the evidence token and keeps `origin_secret`.** Only
  `scripts/deploy.sh --update --rotate-origin-secret` writes a new random `origin_secret`, replacing a secret the user
  set in the verifier's Secret Store.
- **No custom domain.** `host` is the verifier's own `edgecompute.app` name and the only `Host` it accepts. A domain of
  the user's needs a domain on the service, a TLS certificate, DNS and a `host` change: the reference has none of it.
- **Demo Bank stays deployed** (removing it is a recipe change).
