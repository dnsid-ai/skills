# Deployment and teardown

Reference for `scripts/deploy.sh` and `scripts/teardown.sh` in `recipes/35-fastly-compute`.

## Is something already deployed?

Every command here runs in a fresh shell, so set nothing beforehand. `scripts/deploy.sh` honours `STATE_DIR`
(default `~/.dnsid-fastly-compute/state`); check the one the user deploys with:

```sh
d="${STATE_DIR:-$HOME/.dnsid-fastly-compute/state}"; if [ -s "$d/terraform.tfstate" ] || [ -s "$d/suffix" ]; then echo "DEPLOYED (or an unfinished teardown) in $d"; else echo "nothing deployed in $d"; fi
```

`scripts/deploy.sh` makes the same check itself and refuses to run over a deployment unless given `--update`: a re-run
changes nothing. An unfinished teardown (`suffix` without state) is finished with `scripts/teardown.sh`.

## What `scripts/deploy.sh` does

1. Checks the tools; refuses over an existing deployment (above), and over a state holding anything the recipe didn't
   make; says whom `/accounts` will trust, prominently when `DNSID_TRUSTED_GOVERNANCE` is unset (every sandbox agent).
   Over a deployment (`--update`, `--dry-run`) an unset input keeps what the state records for `/accounts` and
   `/internal`, and it is refused when that can't be read. `--record` stops here, after rebuilding `$DEPLOY_OUT` from
   the state (`"confirmed": false`; no login, nothing in the account changed).
2. The login: the Fastly CLI on the PATH (`fastly auth login` once; the script reads `fastly auth token`), or
   `FASTLY_API_TOKEN` for an automated run (then, with no CLI on the PATH, the pinned v17.1.0 is installed into
   `$STATE_DIR/bin`, SHA-256 checked). The token reaches curl on stdin (`-K -`) and Terraform as `FASTLY_API_KEY`, never
   a command line; it is checked against `https://api.fastly.com/current_user`.
3. Key Value Store and Secret Store on the plan (read-only listings; 403 means the product is missing).
4. `npm ci` (once per lockfile); the trust list through the recipe's policy loader (`scripts/lib/check-trust.mjs`:
   refused lists stop here); `node scripts/build.mjs` (both packages into `pkg/`).
5. `terraform init` (`-backend-config=path=$STATE_DIR/terraform.tfstate`, `TF_DATA_DIR=$STATE_DIR/.terraform`).
   `terraform plan`, saved, and each Config Store entry printed as a `== policy <entry>:` line, `kept`, `CHANGED` or
   `new`. From nothing every entry is `new`: `routes`, `trusted.accounts` and `trusted.internal` with the values that
   will be written (read from `infra/main.tf` and the plan's inputs, since Terraform's own plan shows the whole map as
   `(known after apply)`), `host` and `origin_host` as `(known after apply)`, their suffix not made yet. `--dry-run`
   stops here: nothing applied, no secret written. An update first rewrites `$DEPLOY_OUT` with `"confirmed": false`; then
   `terraform apply` of that saved plan, and `$DEPLOY_OUT` again. The apply makes drafts only (`activate = false`,
   `stage = false`). From here on, a failure of a deploy from nothing tears it down (`scripts/teardown.sh`); a failed
   `--update` tears nothing down. Over a deployment, before the plan (`scripts/lib/lifecycle.mjs`): the ownership
   check as teardown makes it; what serves, read from Fastly (each service's active version, and which of the two
   policy slots the verifier's active version links); an interrupted update settled; and, for `--update` (which needs
   `DNSID_AGENT_ID` and `DNSID_AGENT_KEY_FILE`), the readiness check on production as it is, the agent's governance in
   the new `/accounts` list. The plan writes the other slot and keeps the serving one as Fastly serves it; a plan that
   would change the serving slot, activate or stage a service, or delete anything is refused before the apply.
6. Writes `origin_secret` (from nothing, or with `--update --rotate-origin-secret`; an update otherwise keeps it), then
   `evidence_token` (32 random bytes each) with `fastly secret-store-entry create --stdin`; `$DEPLOY_OUT` names the new
   token (the previous one beside it) before it is written, and alone after. A deploy from nothing then activates both
   first versions through the API (`PUT /service/{id}/version/{n}/activate`), before steps 7 and 8.
7. Waits (up to 10 minutes) for an unsigned request to `/accounts` to get 403.
8. The prerequisite check (`scripts/lib/canary.mjs`, `GET /__dnsid/selfcheck` with the evidence token): one fetch
   through a dynamic backend bound to a checked address, then twelve backend requests in one execution (a trial account
   allows ten). After an update the edge can still hold the previous token for some tens of seconds and answers the
   path `no_route`: the check waits for the new token (up to 180 s) before its three attempts count. `fail` or `inconclusive` stops the deploy with `"confirmed": false` in `$DEPLOY_OUT` (a deploy from
   nothing is then torn down, record included).
9. The readiness check (`scripts/lib/readiness.mjs`), each request checked against Demo Bank's records of its
   `X-Test-Id`: an unsigned request, a path with no route and a `Host` the deployment doesn't serve refused, none
   reaching Demo Bank. With `DNSID_AGENT_ID` and `DNSID_AGENT_KEY_FILE` set (the user's agent, with approval), a request
   signed by it must be allowed and answered by Demo Bank with that agent's own account, its ingress and access on
   record there with that identity; then it says `deployed and verified with a signed request`, and without them
   `deployed; signed readiness NOT confirmed`. A failed check stops the deploy like step 8. The key is read only to
   sign. A record that can't be read, or is another test ID's, fails the check and never counts as absence; the
   signed request's records are waited for up to `READINESS_SETTLE_S` (60 s), and "never reached Demo Bank" counts only
   when re-read that long after the last request, as the live suite settles. Ran on Fastly 2026-11-22 without an agent,
   before the reading and settling were added, and 2026-11-23 without an agent, with them (the refusals' absences
   read after the settle), then once more by hand with a disposable agent: allowed with its own account and on record,
   and the request signed for the unserved `Host` refused by the verifier `signature_invalid` (locally `wrong_host`),
   never reaching Demo Bank. A record that can't be read and a late record, local stand-ins only.
   An update instead (2026-11-24; stand-in tools and a fake Fastly API only, NOT YET TESTED on Fastly): the verifier's
   draft staged and checked on its staging address (`READINESS_CONNECT`), against the new trust list
   (`READINESS_TRUST`), a signed `/internal` refused `untrusted_governance`; then activated and checked on production
   twice in a row, every verifier decision, the signed allow among them, saying the new version
   (`X-DNSid-Service-Version`, `READINESS_VERSION`) and Demo Bank's answers its own (`X-Demo-Bank-Service-Version`,
   `READINESS_BANK_VERSION`): an answer that doesn't say it fails; a production failure reactivates the previous
   version and checks it, and a revert that fails or isn't confirmed fails the update. Demo Bank only when its
   bundle changed (`pkg/build-info.json`), after the verifier, staged and checked to refuse without the origin secret;
   a build of another origin contract stops before anything is activated. `--no-staging` skips staging, with a
   warning; `scripts/deploy.sh --rollback` reactivates the recorded previous versions after checking their slot.
   `$STATE_DIR/lifecycle.json` holds what serves, the rollback target and the phase; never the agent or a secret.
10. Writes `$DEPLOY_OUT` again (default `$STATE_DIR/deploy.json`, mode 600), `"confirmed": true`: the endpoint and
   hosts, the `bypass` targets, `evidence`, `policy` (every entry as applied), the timing, the IDs and package hash. Its path is kept in `$STATE_DIR/deploy-out`.

Nothing is written to the repository but `pkg/` and `.build/` (both gitignored).

## What it creates (all named with a random suffix)

Two `fastly_service_compute` (`dnsid-edge-<suffix>`, `dnsid-demo-bank-<suffix>`, `force_destroy`), each with a `domain`
block for its `*.edgecompute.app` name; two `fastly_configstore`, each with its `fastly_configstore_entries` (the policy's two slots); `fastly_secretstore`;
`fastly_kvstore` (Demo Bank's records of each test request, one-hour TTL, which the live tests read back); the links.
Cost while up: Fastly bills by the account's plan and usage, denied requests included; whether a short test stays
inside an allowance depends on both, so the user checks their plan. Nothing should stay deployed longer than the test.

## Before approval: what you can show

1. **Without any login:** the resources (the list above, from `grep -nE '^(resource|data) ' infra/*.tf`) and the Config
   Store entries as they will be, resolved: `check-policy.mjs`'s `entries` (SKILL.md step 3), with `trusted.accounts`
   stated even when it is the sandbox default.
2. **With the user's login** (after `fastly auth login`), Terraform's own plan; it creates nothing and writes no secret:

   ```sh
   DNSID_TRUSTED_GOVERNANCE='<ids>' scripts/deploy.sh --dry-run
   ```

   It runs every check before the apply. Without the login it stops at the login, and so does a bare `terraform plan`
   (`Error: no API key for Fastly`). The names show as known after apply: the suffix is random. The `== policy` lines
   under the plan state the routes and both routes' trust: show them with the plan.

## `scripts/teardown.sh`

`scripts/teardown.sh --dry-run` lists what it would destroy, from the state (no Terraform; with a login it also runs
the checks on Fastly below); show it to the user before asking for approval. Both refuse, destroying nothing, when the
state holds anything the recipe didn't make (guardrail 10), or when Fastly doesn't show the state to be this
deployment: the signed-in account must be the one `deploy.sh` recorded, and each service its id, name, account,
the recipe's comment and, on its active version, links to this deployment's stores. Each store must have its name,
and its id where the answer has one. A deployment with no recorded account (made by earlier scripts, or the file
lost) is refused; `scripts/teardown.sh --record-signed-in-account`, signed in to the account it is in, records that
account only if every resource in the state shows it, then tears down as usual (with `--dry-run`, records nothing). Ask
the user before using it, and show the dry run first. One run at a time: `deploy.sh` and `teardown.sh` share a lock in `$STATE_DIR`. Then `terraform destroy` from the same state (retried: a store waits on its service link), then
lists the account's services, Config Stores, Secret Stores, KV Stores and domains, every page of each, and
fails if anything with the suffix remains or a listing fails; a store or domain listing refused with 403 counts as
empty only when Terraform never made that kind. The suffix is kept until that check passes, so a second run checks
again. It removes the deployment record wherever `DEPLOY_OUT` put it, and only that record. Deleting the Secret Store deletes the two secrets.

**What teardown leaves on the user's machine.** Nothing of the deployment (the state, its backup, the suffix and the
record are removed), but the state directory itself stays, `$STATE_DIR` (default `~/.dnsid-fastly-compute/state`):

- `bin/fastly`, the pinned Fastly CLI v17.1.0 (about 28 MB), only where `deploy.sh` installed it (`FASTLY_API_TOKEN`
  with no CLI on the PATH);
- `.terraform/`, Terraform's providers (about 39 MB);
- `apply.log`, the last apply's output, which names the destroyed services' and stores' ids, and `terraform-init.log`.

Also outside the repository: the validate folder and Viceroy under `${XDG_CACHE_HOME:-~/.cache}/dnsid-fastly-compute/`
(SKILL.md steps 3 and 4), and the tests' `dnsid-viceroy-*` folders in the temporary directory. In the recipe:
`node_modules/`, `.build/`, `pkg/` and the `live-out/` the live tests wrote (all git-ignored). Name these to the user,
who may delete them; don't delete them yourself. A later deploy reuses the CLI and the providers.
