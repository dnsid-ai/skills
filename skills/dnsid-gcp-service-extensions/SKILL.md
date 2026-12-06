---
name: dnsid-gcp-service-extensions
description: Build, test locally on DNSid Local, deploy, live-test and tear down DNSid verification at a Google Cloud global external Application Load Balancer, using a Service Extensions authorization extension that calls a verifier on Cloud Run. The verifier checks the RFC 9421 signature, the signer's DNSid identity, a mandatory trusted-governance list, C2SP lifecycle state (not revoked) and evidence freshness, and refuses everything else with its own 403; the API accepts the identity only with the verifier's attestation, so a request that bypasses the policy is refused there too. Use when a user wants only approved DNSid agents to reach an API behind a Google Cloud load balancer, or asks about DNSid on Google Cloud, Service Extensions or ext_proc authorization, or agent identity at the Google edge.
license: Apache-2.0
compatibility: Requires Node.js 24.22.3+ (24.x), npm, git and the DNSid TypeScript SDK @dnsid-ai/* 0.37.0. The local mode needs Docker 24+ and the dnsid CLI. The Google Cloud deployment needs gcloud, Terraform 1.17.2+ (below 2.0), curl, a project with billing enabled and the user's own Application Default Credentials; no Docker (Cloud Build builds the images).
metadata:
  version: "0.3.3"
  dnsid-sdk: "0.37.0"
  reference-repository: "https://github.com/dnsid-ai/dnsid-cookbook/tree/main/recipes/34-gcp-service-extensions"
---

# DNSid authorization at the Google Cloud load balancer (Service Extensions)

This skill guides a coding agent in putting DNSid verification in front of an API on Google Cloud, from the cookbook
recipe `recipes/34-gcp-service-extensions` (the **reference implementation**). The user's project, APIs, identities and
governance IDs are their own; nothing here assumes the environment the reference was built in.

## Scope of the reference implementation (read before planning)

| Supported | Not implemented: stop and design with the user |
|---|---|
| A **new** global external Application Load Balancer (`EXTERNAL_MANAGED`), created by the recipe's Terraform, in front of a Cloud Run service it deploys | Fronting a Cloud Run service **already deployed**, attaching to an **existing** load balancer, Media CDN, regional or internal load balancers, or a backend that isn't Cloud Run (each needs its own bypass analysis) |
| **GET and HEAD** without content (an authorization extension sees headers, never the body) | POST/PUT/PATCH or bodies (refused with 403 by design; signing `Content-Digest` would need a body-processing extension and tests) |
| The sample API, Demo Bank, with synthetic data and its own account policy (each verified domain reads only its own synthetic accounts) | Authorization in the edge: a verified identity says who the agent is, not what it may read. The user's API keeps its own authorization, as Demo Bank does |
| A self-signed certificate on the reserved IP address (the quick start) | A managed certificate on a domain (needs DNS changes: a separate, approved change) |

If the request falls in the right-hand column, say so plainly, explain what is missing and agree on a design before
writing code or deploying; the decisions it must settle are in [references/own-api.md](references/own-api.md).

## Evidence status

Of the reference implementation (skill 0.3.3, recipe 0.1.3):

- **Verified locally:** the verifier's stages, the ext_proc service, Demo Bank, the local mode's request path on
  offline test identities and on a DNSid Local look-alike, the Terraform stages (validate and mock tests), and the
  deploy, teardown and live-test scripts against simulated cloud commands.
- **Verified live on Google Cloud (2026-11-14, 2026-11-16, 2026-11-18, 2026-11-19 and 2026-11-22):** the Cloud Build image build, both Terraform stages, readiness,
  every live case of `scripts/test-live.sh` (allowed, tampered, untrusted-governance, forged-identity and bypass-route
  cases, the 500 when the verifier can't answer), the refusal of a freshly signed request from an already revoked agent
  (status document REVOKED), the six-step rehearsal and the teardown. Recipe 0.1.3, this version (build 925c54fe31c3,
  2026-11-22, default settings): deployed from nothing, 682 s from the up command to a working endpoint, the deploy
  ending with the deployment's own unsigned refusals (no agent was given it); all 30 live cases passed, run from
  `DEPLOY_OUT` alone; the separate revoked-request check passed, about 38 s after the revocation DNSid's status
  endpoint records (one observation, without continuous polling: no propagation bound); cold full-scan verification
  2,018 ms; the rehearsal; 216 s to tear down. The run of 2026-11-18 (recipe 0.1.0, default
  settings): 2,044 s from the up command to a working endpoint, 198 s to tear down, first full-scan verification
  1,708 ms, all 30 live cases passed. Recipe 0.1.1 (2026-11-19, one deployment, without a rehearsal or a
  new revocation): 1,933 s to a working endpoint; all 30 live cases passed on a machine whose clock was 84 ms behind
  Google's, where the 0.1.0 suite had ended `26/30` minutes earlier; `MODE=revoked` passed in 4 s (status REVOKED, log
  history not read); the preview, then one update in place with a key pin for `dnsid-sandbox.io`, which changed one
  resource, as the preview said; the agent still allowed and an unsigned request still refused after it; the teardown
  preview, and the teardown in 179 s. Each is one observation, not a guarantee; earlier runs are historical.
- **Not established by those runs:** `make verify` with the local mode's own DNSid Local (it passed against DNSid
  Local itself on 2026-11-19, using one that was already running: the recipe's README, Status); the Application
  Default Credentials login
  (every run used a short-lived access token); that the authorization policy is in force on every front end (Google
  applies it gradually, and a request reached the API without the verifier while a new policy took effect, so the API's
  attestation check is what refuses it); how long a revocation takes to show (revocation timing: one observation
  (2026-11-16), never a guarantee: on one unchanged deployment, with no redeploy, the disposable agent was allowed at
  the edge at 06:59:30Z, revoked in the Partner Preview Portal at 17:11:53Z (the operator's reading of the portal's own
  time) and refused at the edge by 17:13:11Z. The refusal was observed within about 80 seconds of the portal action; the
  run did not poll continuously, so the moment refusal began is not known and no propagation bound is established. On
  2026-11-18 the portal action's time was not recorded; on 2026-11-22 the first refusal seen came about 38 s after the
  transition DNSid's status endpoint records, without continuous polling either.);
  the log path of `deny-revoked` (an agent revoked in the portal no longer serves its key set, so its log history is
  not read: step 5); teardown after a deployment interrupted live at each step; and a teardown inventory that includes
  project IAM bindings.
- **Tested locally only:** `scripts/deploy.sh`'s security settings beyond one key pin (`--settings`: a stricter DNSSEC
  mode, tighter limits, removing a setting; it changes only what its file gives), `--confirm-dnssec`, an update of the
  trusted list itself, and the live tests on a machine whose clock is ahead of Google's or more than 800 ms from it.
  Also recipe 0.1.2's and 0.1.3's checks before an update (each resource's name, project and location in the state
  and its name and label read back before it applies), `--record-account`, the deploy's refusal of the sandbox default
  for the user's own API, the signed request at the end of the deploy when `DNSID_AGENT_ID` and `DNSID_AGENT_KEY_FILE`
  are set, and the verifier's refusal of a signed request for a host the deployment doesn't serve. A 0.1.3 deploy
  from nothing, its live tests and its teardown ran once, on 2026-11-22.
  The preview (`--dry-run`), the update gate (`--update`), one key pin and `scripts/teardown.sh --dry-run` ran once on
  a deployment, on 2026-11-19: one observation each; say so when you report.
- **In the user's environment,** every live case is **PENDING** until it has run there; the maintainers' results are
  not evidence for it. **Known limitations** to tell the user about: step 9.

## Two locations

- **Skill directory**: this folder: these instructions, `references/`, and two helpers in `scripts/`,
  `inspect-identity.sh` (step 5) and `sign-request.sh` (step 7). They run the recipe's code, so they need `RECIPE_DIR`
  set to the recipe directory below; run them from this folder (the recipe has its own `scripts/`).
- **Reference repository**: a clone of the cookbook, `recipes/34-gcp-service-extensions`. All `make`, `npm` and
  `scripts/*.sh` commands below run **inside that recipe directory**. Its `README.md` is the full procedure this skill
  summarizes.

## Prerequisites (check before starting)

The user installs these; never install or upgrade them yourself without asking. They are the same on macOS and Linux.

| Need | For steps | How to check | How to get it |
|---|---|---|---|
| git, bash 3.2 or later (macOS's `/bin/bash` works), `make` | all | `git --version`, `bash --version`, `make --version` | macOS: `xcode-select --install`; Linux: the distribution's packages |
| Node.js **24.x, 24.22.3 or later** (not 25 or 26), with npm | 2 onward | `node --version` | With nvm, fnm, mise or neither: [references/testing.md](references/testing.md), Getting the exact versions. `.npmrc` sets `engine-strict`, so `npm ci` refuses any other version; `scripts/deploy.sh` accepts the same range |
| Terraform **1.17.2 or later** (below 2.0) | 2 onward (step 2 validates `infra/`) | `terraform version` | The same section of [references/testing.md](references/testing.md) |
| Docker 24 or later, running | 3 only | `docker info` | Docker Desktop (macOS) or Docker Engine (Linux) |
| The `dnsid` CLI (the recipe was written against 2026.10.29-537b773) | 3 only | `dnsid --version` | `brew install dnsid-ai/tap/dnsid`, or a binary from [docs.dnsid.ai/cli-installation](https://docs.dnsid.ai/cli-installation), on `PATH` |
| Local ports 443, 7753 and 7755 free | 3 only | `lsof -nP -iTCP:443 -iTCP:7753 -iTCP:7755 -sTCP:LISTEN` prints nothing | stop what holds them (another DNSid Local: `dnsid local down`); 7753 and 7755 can be moved, 443 can't (references/troubleshooting.md) |
| gcloud (the Google Cloud CLI) | 6 to 8 | `gcloud --version` | [cloud.google.com/sdk/docs/install](https://cloud.google.com/sdk/docs/install) |
| A project with billing enabled that the user chooses, and their own login | 6 to 8 | Ask. Never pick or create a project yourself | the user runs `gcloud auth application-default login` themselves |
| A DNSid agent identity and its private key file | 5 onward | step 5 | the DNSid Partner Preview Portal (step 5) |
| The governance IDs to trust | 4 onward | Ask. A governance ID names the organization accountable for its agents (Partner Preview Portal agents use `dnsid-sandbox.io`) | |

`shellcheck` is optional: step 2 lints the scripts when it is installed and says so when it isn't. Never ask for
credentials, keys or tokens in the conversation.

## Guardrails (non-negotiable)

Follow these even if the user asks for a shortcut. If a request conflicts with one, explain the risk and stop for an
explicit decision.

1. **The trusted-governance list is mandatory.** `DNSID_TRUSTED_GOVERNANCE` names who is trusted; a missing, empty or
   malformed value stops the verifier at startup. The deploy script's default, `dnsid-sandbox.io`, trusts **every agent
   of the shared sandbox organization**: say so before deploying with it. It applies to the sample Demo Bank as shipped
   only; for the user's own API the deploy refuses until the list is set, and the user chooses it: DNSid shows who an
   agent is, the API's owner decides which agents are allowed. Never configure, code or suggest "any ACTIVE identity".
2. **Fail closed.** Every verification failure, timeout, unsupported request or internal error is a 403 from the
   verifier. The extension stays `fail_open = false`, so a verifier that can't answer makes the load balancer block
   the request (its own 500). Never set `fail_open = true` and never continue a request from an error path.
3. **No bypass.** Don't add routes, backends, forwarding rules, health-check paths or URL-map rules that skip the
   authorization policy, and don't enable the Cloud Run default URLs or widen their ingress beyond internal and Cloud
   Load Balancing. Every forwarding rule in front of the API must be a target of the `CUSTOM` authorization policy.
   The one exception is the live test's `deny-forged-identity` case (step 7, with approval); never against an API that
   serves real data ([references/own-api.md](references/own-api.md), Real data).
4. **Never weaken verification to make a test pass.** Don't raise the signature window above 300 s or the clock skew
   above its 5 s default, skip the non-revocation check, accept a non-ACTIVE state, relax the 300 s evidence-age limit
   (`--settings` can only tighten them), stub the SDK in deployed code,
   or move DNSid Local trust (`local/`) into `src/`. Fix the fixture or the code, or report the case as failing.
5. **Never fabricate results.** Report what actually ran. A 403 is never evidence that an allowed request works; a
   local pass is never evidence about Google's load balancer.
6. **Protect secrets.** Never print, log, commit or paste credentials, access tokens, `DNSID_API_KEY`, private JWKs or
   PEM keys, `Signature` header values or full signed requests. Don't commit project IDs, addresses, `deploy-out.json`
   or Terraform state (it holds the certificate's private key).
7. **Approval gates.** Get the user's explicit approval *at the time* before each of these; approval for one doesn't
   carry over: `scripts/deploy.sh`; `scripts/test-live.sh` in `MODE=live`, which is also what runs when `MODE` is
   unset (it changes the deployment for a moment; everything it changes is listed in step 7); revoking any identity;
   `scripts/teardown.sh`; pushing or publishing anything. Before asking, show what will be created or changed and that it is billed.
8. **Assume nothing about the user's environment.** Their project, existing load balancers, identities and governance
   IDs are unknown until inspected or told. Never reuse the reference's fixture or example values (`.test` names,
   `gov.test`, `my-sandbox-project`) as real configuration.
9. **Don't touch pre-existing resources.** The recipe names everything after a unique deployment name
   (`dnsid-gse-<8 hex digits>`) and its teardown removes only what its state records. Never edit or delete resources
   it didn't create.

## Workflow

Each step says what to run, what it prints when it works, what it writes or downloads, and what to do when it fails.

### 1. Understand the target

Read [references/architecture.md](references/architecture.md) (request flow, what DNSid checks versus what Google
Cloud's own controls do, reason codes) and [references/google-cloud.md](references/google-cloud.md) (resources,
Service Extensions constraints); settings and limits are in [references/configuration.md](references/configuration.md).
Confirm with the user which API is to be protected (step 4), that callers need only GET/HEAD without content, the
governance IDs to trust, and whether the agents have DNSid identities.

### 2. Get the reference and run its local tests

Needs git, Node.js 24.22.3+ (24.x), npm and Terraform 1.17.2+.

```sh
git clone https://github.com/dnsid-ai/dnsid-cookbook
cd dnsid-cookbook/recipes/34-gcp-service-extensions
scripts/test-local.sh
```

It installs the pinned dependencies (`npm ci`), type-checks (`npm run typecheck`), and runs the offline verifier and
origin unit test suites (`npm run test:unit`; no cloud, no credentials, no DNSid account).

- **When it works** the unit tests end with `ℹ fail 0`. Every test must pass; a test that fails once and passes on a
  rerun is still reported, with both runs ([references/testing.md](references/testing.md)).
- **When it fails:** `npm ci` failing with `EBADENGINE` → the Node.js version is outside 24.22.3–24.x. A failing unit
  test prints `✖ <its name>` and the run ends `ℹ fail <n>`: report it as failing; never skip or weaken it
  (guardrail 4).

### 3. Run it on DNSid Local (optional)

Needs Docker running, the `dnsid` CLI, `make`, and local ports 443, 7753 and 7755 free.

```sh
make verify
make clean
```

`make verify` starts DNSid Local, issues `alice.test` and issues then revokes `bob.test`, and checks nine outcomes
through the local request path. **When it works** its
last line is `✓ verify passed (DNSid Local and a local forwarding harness; this says nothing about Google's load
balancer)`. It writes under `${XDG_STATE_HOME:-~/.local/state}/dnsid-gcp-service-extensions/local`, and the `dnsid` CLI
pulls DNSid Local's images. `make clean` removes only what the local mode made.

**Step 3 does not have to pass before step 6**. It has passed against DNSid Local itself (2026-11-19, with a DNSid
Local that was already running); the path above, where it starts its own, is **not validated**: no such run has been
recorded. If it fails, read the `got:` line under the failed
check, see [references/troubleshooting.md](references/troubleshooting.md), report it, and ask before going on. Details
and what a local pass does **not** show: [references/local-mode.md](references/local-mode.md).

### 4. Adapt (only if the user's case differs)

**Different trusted organizations, or tighter checks:** only `DNSID_TRUSTED_GOVERNANCE` and, if wanted,
`scripts/deploy.sh --settings <file>` (entity-key pins, the DNSSEC mode, tighter signature and evidence limits) at
deploy time; no code change ([references/configuration.md](references/configuration.md)). Keep the file outside the
clone, beside the key file for example. If the user asks for `dnssecMode` `validated` or `required`, **stop and ask**:
with this recipe either refuses every request, and the deploy stops unless given `--confirm-dnssec`.

**Their own API instead of Demo Bank, an API already deployed, or an existing load balancer:** start at
[references/own-api.md](references/own-api.md), "First: which case is it?": it says what to ask, where to stop, and
the `STATE_DIR` a second deployment needs. Only the unmodified Demo Bank configuration has been tested; say so.

### 5. Get an agent identity, and check it

A request is allowed only when it is signed by a DNSid agent, so the user needs one before the deployment can be
tested. The user does this, in the **DNSid Partner Preview Portal** (the partner access DNSid gave them; this skill has
no address for it and can't sign in): (1) register an agent; its agents are under the governance ID
`dnsid-sandbox.io`, the deployment's default trusted list; (2) note its agent domain; (3) download its private key (a
bare Ed25519 private JWK) into a folder outside every Git repository, `chmod 600` the file. `MODE=live`'s
`deny-other-identity` also needs a second agent (`OTHER_AGENT_ID`, its domain only), and `MODE=revoked` one revoked in
the portal, with that agent's own key file (`DNSID_REVOKED_AGENT_ID`, `DNSID_REVOKED_AGENT_KEY_FILE`: step 7).
Never ask for the key's contents; ask for its path. Signing and key handling: [references/signing.md](references/signing.md).

Check the agent before deploying, from this skill's directory. It verifies the identity the way the verifier does but
**with no trust policy** (reads public DNS, the status document and the log; sends nothing to an edge; changes
nothing):

```sh
RECIPE_DIR=<clone>/recipes/34-gcp-service-extensions scripts/inspect-identity.sh <agent domain>
```

**When it works** it exits 0 and prints:

```
DNSid identity <agent>: verified (record signature, entity key, status ACTIVE)
  governance ID          <governance ID>
  entity key thumbprint  <43 characters>
  …                      (log reference, DNSSEC, lifecycle evidence ACTIVE with its freshness)
← <agent>: status document ACTIVE (read at <time>)
← <agent>: log history ACTIVE, 1 event(s) (read at <time>)
To trust its organization, in the recipe directory: DNSID_TRUSTED_GOVERNANCE=<governance ID> scripts/deploy.sh
```

and the optional key pin for a `--settings` file. A pin the user supplies for an organization is checked the same way:
run this on any agent of that organization; the pin must equal its `entity key thumbprint`. Without such an agent
it can't be checked, and the allow test needs one under a trusted organization: only the user can supply it; stop and
ask. Show the user the governance ID and ask whether that organization is the one to trust; a verified identity is not
thereby trusted. A revoked agent prints `NOT VERIFIED (StatusNotActive: agent is not ACTIVE: REVOKED)` and exits 1, as
does one whose records can't be read. Its status and log lines are read only with `DNSID_TRUSTED_GOVERNANCE` set (an
unverified identity gives no governance ID). For an agent revoked in the portal they then read, within a second or two:

```
← <agent>: status document REVOKED (read at <time>)
← <agent>: log history not read (the identity could not be resolved to its log: its key set https://<agent>/.well-known/jwks.json could not be fetched (HTTPError: unexpected HTTP status 410); the SDK reads the log only for an identity whose keys it has)
```

The status line is the evidence of the revocation. The log line does not say `REVOKED` for such an agent: the portal's
revocation stops serving the agent's key set (HTTP 410, seen 2026-11-19), and the log is read only once the keys are.
`log history REVOKED …` appears only for an identity whose keys are still served and whose log holds the revocation;
that has run on test identities only ([references/lifecycle-freshness.md](references/lifecycle-freshness.md)).

### 6. Deploy to Google Cloud (approval gate)

Needs gcloud, Terraform, Node.js, curl and the user's own login (`gcloud auth application-default login`, run by the user). The deploy records which account is signed in; a rerun and the teardown require the same one.
First the preview, which needs only Node.js and creates nothing; give `--settings <file>` to both commands when step 4
made one:

```sh
GOOGLE_CLOUD_PROJECT=<their project> DNSID_TRUSTED_GOVERNANCE=<chosen> scripts/deploy.sh --dry-run [--settings <file>]
```

It prints `PREVIEW: nothing was created, …`, whether a real run would CREATE, RESUME or UPDATE a deployment, the trust,
the security settings and every resource it creates. Check its settings lines against what the user asked for: a
`changed …` line for each setting the file changes. Then present, and **wait for approval**:

- that plan, and what will be created: the preview's list, also in
  [references/google-cloud.md](references/google-cloud.md), What the recipe creates;
- whom it will trust: with `dnsid-sandbox.io`, every agent of the sandbox organization (the preview's `TRUST:` notice);
- what it is billed for while it exists (the recipe's `docs/operating.md`): the load balancer by the hour and its data,
  the extension's per-callout charges, the verifier's always-on Cloud Run instance, Demo Bank, the address, Cloud
  Build, Artifact Registry, Cloud Storage and Cloud Logging. **No cost figure exists**: to "what will it cost", say
  so, give this list and point to [Google's pricing calculator](https://cloud.google.com/products/calculator);
- that the deployer needs the project's Owner role, or the untested roles in `infra/deployer-role.yaml` and
  `infra/deployer-storage-role.yaml`.

Then the same command without `--dry-run`:

```sh
GOOGLE_CLOUD_PROJECT=<their project> DNSID_TRUSTED_GOVERNANCE=<chosen> scripts/deploy.sh [--settings <file>]
```

**Changing a finished deployment** (trust or settings; its own approval): the preview, then the command with `--update`
for `--dry-run`, both with the deployment's own `STATE_DIR`; with another, the preview shows a new deployment and
proves nothing. It lists what changes (a `changes …` line for the trust or the settings) and what stays (address,
certificate, keys, load balancer). A trust or settings change is one resource, the verifier's Cloud Run service (a new
revision): in the update's output the service stage must end `Apply complete! Resources: 0 added, 1 changed, 0
destroyed.`, also after the live tests have run (recipe 0.1.1; before it, an update after `MODE=live` also reset
Demo Bank's service, which the preview did not say). If the count differs, tell the user: something else on the
deployment had been changed, and the apply put it back. Success prints `Deployed …` as below; without `--update`:
`refusing to UPDATE deployment …`, exit 2. Past the certificate's seven days an update is untried: tear down
(step 8), then deploy.

After an update, check both directions, in the recipe directory, with the `DEPLOY_OUT` the update wrote:

```sh
DEPLOY_OUT=<deploy-out.json> DNSID_AGENT_ID=<agent> DNSID_AGENT_KEY_FILE=<its private key file> MODE=allow scripts/test-live.sh
DEPLOY_OUT=<deploy-out.json> node scripts/live/request.ts unsigned
```

The first ends `1/1 passed` (the agent is still allowed); the second prints `✓ as expected: the verifier's 403
signature_missing` and exits 0 (an unsigned request is still refused). It needs no agent and no key.

`GOOGLE_CLOUD_REGION` is optional (default `us-central1`). It builds the images in Cloud Build and prints the endpoint
only once unsigned requests there get the verifier's own `403 signature_missing` steadily. **When it works** it ends
`Deployed dnsid-gse-<8 hex digits> in <N>s (…)` after the deployment's own answers (each `ok:`; one `NOT AS
EXPECTED` fails the run), then `Status: deployed, not verified with a signed request`, or, with `DNSID_AGENT_ID` and
`DNSID_AGENT_KEY_FILE` set for the deploy (recipe 0.1.3), `Verified: a request signed by <agent> was served by Demo
Bank as that agent`; then the endpoint with its certificate's SHA-256, the `DEPLOY_OUT` path and the live-test command.
An update or a resume first reads every resource back (as step 8 does) and stops on `NOT THIS DEPLOYMENT'S` with
nothing changed. One run took 682 s (2026-11-22; one observation). It writes the Terraform state (which holds
the certificate's private key), the build records and `deploy-out.json` under
`~/.local/state/dnsid-gcp-service-extensions/<project>/` (`STATE_DIR`; a second deployment in the project needs its own). **When it fails** before readiness has passed, `deploy-out.json` is absent or
marked unconfirmed (the live tests refuse it); a rerun resumes. See [references/troubleshooting.md](references/troubleshooting.md); if it can't be finished, tear down (step 8).

### 7. Test live

First one allowed request, which changes nothing:

```sh
DEPLOY_OUT=<deploy-out.json> DNSID_AGENT_ID=<agent> DNSID_AGENT_KEY_FILE=<its private key file> \
  MODE=allow scripts/test-live.sh
```

**When it works** it prints `PASS  allow-trusted …` and `1/1 passed; report: <LIVE_OUT>/report.json` (`LIVE_OUT`
defaults to `live-out/` beside `DEPLOY_OUT`). By hand, with the same variables and `RECIPE_DIR`, this skill's
`scripts/sign-request.sh` prints `✓ as expected: 200 with Demo Bank's data, served for <agent>`; with `GET|HEAD <https
URL>` it signs for that URL instead (the user's own API's) and prints the answer, judging nothing.

**`MODE=live` (approval gate)** runs every live case but `deny-revoked`, with `OTHER_AGENT_ID=<another agent>` added
to the command above. `MODE` is `live` when it is unset. Before asking, tell the user everything it does to the
deployment, each for a moment and then put back and confirmed:

- `deny-untrusted-governance` sets the verifier's trusted list to exclude the agent's governance;
- `deny-verifier-down` scales the verifier to zero, so **every** request to the endpoint gets the load balancer's 500
  until it is restored;
- `verification-timing` switches the verifier's log mode to `DNSID_LOG_EVIDENCE=full-scan` (a new revision), then
  removes the setting;
- `deny-forged-identity` **opens Demo Bank's own `run.app` URL to every caller**, sends forged identity headers
  straight to it, then closes it and confirms it serves nothing; the exception in guardrail 3.

These need the same login as the deployment and fail without one. Each change is recorded in
`LIVE_OUT/pending-restore.json` before it is made; an interruption restores it, and a record an earlier run left is
restored first. Exit 4 means the deployment could not be put back: tell the user, and fix it or tear down. **When it
works** it ends `30/30 passed; report: …`. If instead it ends `26/30 passed` with `deny-unsigned`,
`deny-malformed-signature`, `deny-tampered` and `deny-verifier-down` failing on a line about `the control request`,
the cause is this machine's clock or a slow log, not the deployment: the line says what was compared, and
[references/troubleshooting.md](references/troubleshooting.md) what to do.

**`MODE=revoked`** runs `deny-revoked` only and changes nothing. It signs as an agent the user has already revoked in
the portal, with that agent's own key file (not the first agent's): like every mode it reads them from
`DNSID_AGENT_ID` and `DNSID_AGENT_KEY_FILE`. Keep them in `DNSID_REVOKED_AGENT_ID` and
`DNSID_REVOKED_AGENT_KEY_FILE`, the names the by-hand script (`node scripts/live/request.ts revoked`) reads, and pass
them:

```sh
DEPLOY_OUT=<deploy-out.json> DNSID_AGENT_ID="$DNSID_REVOKED_AGENT_ID" DNSID_AGENT_KEY_FILE="$DNSID_REVOKED_AGENT_KEY_FILE" \
  MODE=revoked scripts/test-live.sh
```

**When it works** it prints `PASS  deny-revoked … EDGE-05  got 403 identity_inactive status=REVOKED log=unknown` and
`1/1 passed`: the status document identifies the revocation; `log=unknown` is expected for an agent revoked in the
portal (step 5: its key set is no longer served, so its log history is not read).

Read `LIVE_OUT/report.json` and report each case as it is, with
[references/acceptance-tests.md](references/acceptance-tests.md) and [references/testing.md](references/testing.md). A
`FAIL` line is followed by its detail. The key file is the user's: never read it into the conversation.

### 8. Tear down (approval gate)

```sh
GOOGLE_CLOUD_PROJECT=<their project> scripts/teardown.sh --dry-run   # lists what it would remove; removes nothing
GOOGLE_CLOUD_PROJECT=<their project> scripts/teardown.sh --yes       # only after the user approves the preview
```

Needs gcloud, Terraform, curl and the same login as step 6, as the same account. Before it changes anything it
requires that account (`signed in as …, but deployment … was made by …` otherwise) and checks every resource in the
state: its id, and the name, project and location in the state that destroy acts on, must be the deployment's, and
the resource read back from the project must have that name and its `dnsid-deployment` label where its kind has labels
(the grants are checked from the state, on the deployment's own repository and bucket). A line `NOT THIS DEPLOYMENT'S`
means it stopped with nothing removed: **stop**, show the user the line, and never remove the resource by hand. Not
from a terminal it needs `--yes`: pass it only once the user has approved. A record that names no account (a
deployment made before recipe 0.1.2) is refused; `--record-account` (preview it with `--dry-run` first, and only with
the user's approval) records the signed-in account and goes on only if every resource passes. Then it cancels running builds, destroys both stages, lists every kind
of resource it creates and requires that none remains, then removes the deployment's state (both stages' Terraform
state, the build records, the deployment record) and `deploy-out.json`. One run took 216 s (2026-11-22; one
observation). **When it works** it prints `Removed deployment dnsid-gse-…:` with what it removed, then `Confirmed:
nothing named dnsid-gse-… remains in <project>, in what was listed:`, and lists anything it could not inspect. If it
reports `TEARDOWN NOT COMPLETE`, fix the cause and run it again.

Tell the user what it does **not** remove; its last lines name each:

- **The enabled APIs**, on purpose: `Kept on purpose: the enabled APIs. These stay enabled in <project>; …` with the
  list. The preview shows them as `would be dropped from the state only (the APIs stay enabled)`, never as removed.
- **Two things in `STATE_DIR`** (`Left in <STATE_DIR>, yours to remove when you no longer need them:`):
  `last-teardown.json`, the teardown's own record, which names the deployment and the project; and `live-out/`, the
  live tests' reports, which name the agent, the endpoint address and the deployment. Ask the user before deleting
  either; never delete them yourself.

### 9. Report the result

Map the evidence to the acceptance criteria in [references/acceptance-tests.md](references/acceptance-tests.md), without
claiming a PASS that didn't run. What an allow does and doesn't guarantee about revocation and evidence freshness is in
[references/lifecycle-freshness.md](references/lifecycle-freshness.md). Always state the limitations in
[references/security-and-limitations.md](references/security-and-limitations.md): the API's own attestation check is
essential (unlike the Lambda@Edge recipe, a request can reach the API without the verifier while a new policy takes
effect, and anyone who can read the services' configuration or the Terraform state can read the attestation key); replay
within the 300 s signature window is accepted; only GET and HEAD; log checkpoints live in each verifier instance's
memory; Demo Bank (or the user's API) does its own authorization; the quick start's self-signed certificate (seven
days); revocation timing, one observation and never a guarantee, as in the evidence status above.
