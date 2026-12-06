---
name: dnsid-vercel-middleware
description: Build, test, deploy and tear down a DNSid verifier in Vercel Routing Middleware (Node.js runtime). It verifies RFC 9421 signed requests, the signer's DNSid identity, a per-route governance trust list, C2SP lifecycle state (ACTIVE) and evidence freshness before Vercel's cache and the API, and refuses everything else with a 403. Use when a user wants only trusted, unrevoked DNSid agents to reach an API on Vercel, or asks about DNSid with Vercel middleware, agent identity on Vercel, or RFC 9421 verification on Vercel.
license: Apache-2.0
compatibility: Requires Node.js 24.x at 24.22.1 or later, npm, bash and curl (OpenSSL for the local tests), and the DNSid TypeScript SDK @dnsid-ai/* 0.37.0. Deployment needs a Vercel account and the Vercel CLI 65.16.0 (pinned in the recipe, run with npx). Optional - Docker and the dnsid CLI for the DNSid Local end-to-end tests.
metadata:
  version: "0.2.0"
  integration-version: "0.1.0"
  dnsid-sdk: "0.37.0"
  reference-repository: "https://github.com/dnsid-ai/dnsid-cookbook/tree/main/recipes/33-vercel-routing-middleware"
---

# DNSid verification in Vercel Routing Middleware

This skill guides you in deploying a **DNSid gate in Vercel Routing Middleware** from the cookbook recipe
`33-vercel-routing-middleware` (the reference). Every command runs in a copy of the recipe, and `scripts/deploy.sh`
always creates a **new Vercel project with the middleware and the Demo Bank sample API**. The user's Vercel team,
agents and trust list are their own; nothing here assumes the environment the reference was built in.

**The user's own API** goes in as routes added to that new project, beside Demo Bank: follow
[references/own-api.md](references/own-api.md) with this workflow, the whole procedure from the questions to the live
checks, with the step below each of its steps belongs to. After a deployed sample, add them as in step 8.

**Evidence status of the reference (skill 0.2.0, integration 0.1.0):**

- **Run:** unit tests with real Ed25519 signatures and the SDK's real signature verification (stand-ins for DNSid
  lookups and log evidence); the SDK's outbound guards against an in-process DNS stub; the deploy and teardown order
  against a stand-in CLI.
- **Run live eight times (2026-11-17, three times 2026-11-18, 2026-11-19, twice 2026-11-22, 2026-11-30), each on its
  own deployment from nothing:** all 23 live cases passed each time, and on all but the 2026-11-19 and 2026-11-30 ones
  a revoked disposable agent was refused `NOT_ACTIVE` with no redeploy (the fourth only refused the agent revoked
  before it). No request between a revocation and its check was recorded, so no time to denial. On 2026-11-22
  (`46d7ce5c86c2`): a fresh agent allowed, revoked and refused on the same deployment, a complete decision record for
  every request the middleware decided, deployment 26 s, default teardown 6 s keeping 73 records (one observation
  each). The latest (2026-11-30, the code of `deec2a6026b8`) was the first staged deploy: checked at its own URL,
  then promoted, working in 66 s with a signed check; 23 of 23 before its updates and after them; an update adding a
  governance ID and a setting, one removing both (`--remove`), a candidate refused at its own URL and never
  promoted, and one that failed at the production address, rolled back and checked (step 8); the demo's preflight,
  17 of 19; teardown, nothing left. No agent was revoked that day: the one revoked on 2026-11-22 was refused
  `IDENTITY_UNVERIFIED` (its `_dnsid` record withdrawn), not `NOT_ACTIVE`.
  **Until 2026-11-19 `scripts/test-live.sh` itself exited 3 on every run that read the logs:** it couldn't tie an
  allowed request to its decision record (fixed that day). On the 2026-11-19 deployment it exited 0, with a complete
  record for each of the 58 requests the middleware decided; that deployment was also updated in place once (step 8:
  what that showed and didn't) and torn down by the default teardown (123 decision records kept, 3 s).
- **Run against DNSid Local (2026-11-19):** the DNSid Local end-to-end tests, 19 of 19 passed (17 of 18 in the first
  run; the case that failed was restaged, the middleware unchanged). A revoked identity is refused `NOT_ACTIVE` by its
  status. DNSid Local withdraws a revoked identity's key set (HTTP 410) with the revocation, so with only the status
  answer held at ACTIVE the refusal is `IDENTITY_UNVERIFIED`; the refusal by the log alone is produced only with the
  test holding the status and the key set as they were before the revocation. **A revocation only the log shows is
  not established end to end,** locally or against hosted DNSid: don't say it is.
- **Not yet run:** a failed promotion and a rollback that fails its own check (stand-in tests only), an update that
  sets or changes a key pin (no pinned deployment has run), and live interruption and fault exercises (DNS, status or
  log down). In the user's own deployment, every live case is
  **not yet tested** until it has run there; never report it as passed from the reference's run.
- **Known limits:** replay within the signature window is accepted; checkpoints are kept in memory per instance;
  DNSSEC mode is `auto` by default; GET and HEAD only. Tell the user (step 9).

## Scope of the reference (read before planning)

| Supported by the reference | Not built: stop and design with the user |
|---|---|
| A plain Vercel project (no framework) with `middleware.js` at the root and the API as Vercel Functions in the same project | **Next.js** (it builds its own middleware/`proxy`; the logic carries over, the entry point and tests don't) |
| GET and HEAD without bodies | Methods with bodies (needs `Content-Digest` covered and checked) |
| The API in the same project, so every URL passes the middleware | An **outside origin behind a rewrite** (needs a secret header the origin checks, and its own bypass tests) |
| A new project per deployment, deleted on teardown | Adding the middleware to an **existing project** (needs a plan, a rollback and approval) |
| The user's API as routes in the new project | An API that needs its own environment variables, a custom domain or dependency install scripts |
| Every route verified | A route open to anyone, such as a health check: this recipe can't serve one (guardrail 3) |

If the request is in the right-hand column, say so, explain what's missing, and agree on a design before writing code
or deploying. Don't stretch the reference to fit.

## Two locations

- **Skill directory:** this folder. Its `scripts/` holds copies of the recipe's `inspect-identity.mjs` and
  `lib/sign.mjs`, plus `sign-request.mjs`, `serve-local.mjs` (the middleware and handlers served on this machine), and
  the last two's tests.
- **Reference:** a clone of the cookbook (`metadata.reference-repository`), working in
  `recipes/33-vercel-routing-middleware`. Every command below runs **inside that folder**, the skill's scripts too:
  step 2 copies them into its `scripts/`. The recipe's `README.md` and `docs/security-model.md` document the quick
  start, security model, and limitations.

## Prerequisites (check before starting)

| Need | How to check |
|---|---|
| Node.js 24.x, at least 24.22.1 (the SDK's floor), npm, git, bash, curl; `find`, `sort` and `shasum` (step 2; stock on macOS, and with Perl on Linux) | the search in [references/node.md](references/node.md): it lists the installed versions that pass, and gives the `PATH` forms for when the passing one isn't first on `PATH`; if none passes, ask the user |
| OpenSSL (local tests and `serve-local.mjs`) | `openssl version` |
| The governance IDs to trust | Ask the user; `inspect-identity.mjs` reports an agent's governance ID (step 2) |
| An agent and its private key file (a Partner Preview Portal download works as-is); for the full live test, a second agent's domain | Not needed to deploy: ask when step 7 nears. Ask for the domain and the key file's **path**, never its contents |

Never install or upgrade system packages or toolchains, or change shell configuration, without asking.
`npm ci` reports a large vulnerability count from the development-only tree (`npm audit --omit=dev` checks what is
deployed); never run `npm audit fix --force`, which replaces the pinned Vercel CLI.

## Guardrails (non-negotiable)

Follow these in every environment, even if the user asks for a shortcut: the user can't waive them. If a request
conflicts with one, explain the risk and offer what the recipe supports. Only guardrails 4 and 7 name a user's
decision.

1. **A trust list is mandatory.** `DNSID_TRUSTED_GOVERNANCE` is never empty, and there is no mode that accepts any
   ACTIVE identity. Reserved names (`.example`, `.invalid`, `.localhost`, `.test`, `.local`) are refused in a
   deployment.
2. **Fail closed.** Every verification failure, timeout, exception, missing setting or unsupported request is the
   middleware's 403 with `Cache-Control: no-store`. Never call `next()` from a `catch` block.
3. **No bypass routes.** No `matcher`, health check, debug or echo route, or allowlisted path that skips verification.
   Every route the API serves is in `src/routes.mjs` with one spelling. This recipe can't leave a route unverified: a
   path not in `src/routes.mjs` gets the middleware's 403 `ROUTE_NOT_ALLOWED`, signed or not. For a route the user
   wants open, offer the choices in own-api.md, step 1.
4. **Never weaken verification to make a test pass.** Don't raise `signature.maxAgeSeconds` above 300, skip
   `verifyNonRevocation`, accept non-ACTIVE states, relax freshness, lower `dnssecMode` without the user's decision,
   inject fetchers or `privateAddressHosts` into a deployment, or edit a live oracle. Fix the cause, or report the case
   as failing. Tests are added only for a route change the user approved, and test the new route.
5. **Never fabricate results.** Report what ran. A 403 is never evidence that an allowed request works.
6. **Protect secrets.** Never print, log, commit or paste a private key, a `Signature` header value, a signed request
   or a Vercel token. Keep the Vercel team, project and deployment ids out of what you read and show: `whoami --json`,
   `project ls`, `deploy.sh` and `teardown.sh` print them, so run them through the filters in
   [references/deployment.md](references/deployment.md), "Ids out of view", as every command below does; never print
   `.deploy/` files whole. If an id is shown anyway, don't copy it into files, commits, messages or reports.
7. **Approval gates.** Get the user's explicit approval *at the time* before each of these; one doesn't carry over to
   another:
   - deploying (`scripts/deploy.sh`), redeploying with a new trust list, and tearing down (`scripts/teardown.sh`);
   - any change to the user's Vercel team or existing projects (Deployment Protection, firewall rules, domains). The
     integration needs none: it creates one new project;
   - running the live tests or requests by hand against the deployment (step 7): they sign with the user's agent key,
     and approval to deploy doesn't cover them;
   - revoking an agent in the portal (only a disposable one, for `MODE=revoked`);
   - pushing to a remote or publishing anything.
   Before asking, show what will be created or deleted, the cost and the exact commands.
8. **Assume nothing about the user's environment.** Their team, projects, agents and governance IDs are unknown until
   they tell you or a read-only command shows them. Never reuse the reference's fixture values
   (`dnsid-edge-fixture.net`, `.test` agents, `restricted.dnsid-edge.invalid`) as real configuration.
9. **Don't touch pre-existing projects.** Teardown deletes only the project id `deploy.sh` recorded.

## Workflow

### 1. Understand the target architecture

Read [references/architecture.md](references/architecture.md) (request flow, the decision in order, reason codes) and
[references/vercel-constraints.md](references/vercel-constraints.md) (what Vercel does before and around the
middleware). Confirm with the user:

- which API is protected: Demo Bank as shipped, or their own;
- which methods each route serves: only GET and HEAD without bodies are built (own-api.md step 1: what a POST gets);
- the organizations to trust, and whether their agents already have DNSid identities;
- whether the team is on Hobby (personal or non-commercial use only) or a paid plan (step 6's `whoami` filter prints it).

### 2. Get the reference and inspect identities

```sh
git clone https://github.com/dnsid-ai/dnsid-cookbook
cd dnsid-cookbook/recipes/33-vercel-routing-middleware
git rev-parse HEAD
node -p 'require("./package.json").version'
```

Until the recipe is published, the clone has no such folder: ask the user where their copy is and work there; never
rebuild it from this skill. Record what you start from (there is no release tag): the commit, or for a copy outside
git, its path, its source and this hash, taken now (the scripts copied in below change it; `npm ci` doesn't):

```sh
find . \( -name node_modules -o -name .deploy -o -name .git \) -prune -o -type f -exec shasum -a 256 {} + | LC_ALL=C sort -k 2 | shasum -a 256
```

The version printed must be `0.1.0` (`metadata.integration-version`); otherwise tell the user this skill wasn't
validated against it. Then install, and copy the skill's scripts in:

```sh
npm ci
cp <skill-dir>/scripts/*.mjs scripts/
```

For each agent the user names, verify it **read-only** and read off its governance ID, lifecycle state and evidence age
(for a stricter `DNSID_MAX_EVIDENCE_AGE_MS`, compare the two: older evidence is refused) and, for a pin, its thumbprint:

```sh
node scripts/inspect-identity.mjs <agent-domain>
```

It exits 0 only when the identity verifies and its logged state is ACTIVE. `RecordNotFound` means nothing is published
under that name. When the user names an organization but no agent yet, carry on: deploying needs no agent. Its ID
is then unchecked until an agent of it is inspected here, before step 7: say so in the plan (step 6).

### 3. Configure

The required setting is `DNSID_TRUSTED_GOVERNANCE` (comma-separated governance IDs; the middleware has no default,
and what `deploy.sh` does when it is unset is in [references/configuration.md](references/configuration.md)).
Entity-key pins, a shorter signature window, stricter freshness and the DNSSEC mode are optional settings within hard
caps, set only when the user asks; everything else is fixed (configuration.md). Take each ID from the
`governance ID (gi)` that `inspect-identity.mjs` printed in step 2; with none named yet, ask before step 4 (no
stand-in: reserved names are refused, guardrail 8 forbids the fixtures'). A DNSSEC mode other than `auto` refuses
**every agent** (configuration.md): if asked for, stop and ask the user to drop it or accept a deployment that allows
no one. Any code change but the user's routes is design work; `engines.node` stays `24.x`, the SDK pinned ([references/sdk-0.37-api.md](references/sdk-0.37-api.md)).

### 4. Build

No build step of the recipe's own: Vercel installs and builds during `deploy.sh`. What is uploaded is in
[references/architecture.md](references/architecture.md) (`.vercelignore`; ADD-11 in `tests/unit/bank.test.mjs` checks
it). To see every handler load from the upload and the settings validate (it prints each, as step 6's check does, and
a `WARNING` for a strict DNSSEC mode or a variable the uploaded code reads that a deployment won't set, own-api.md):

```sh
DNSID_TRUSTED_GOVERNANCE='<governance IDs>' <optional settings> node scripts/serve-local.mjs --check
```

### 5. Test locally

Tell the user first: the pinned Vercel CLI writes its config, telemetry ids and a builder cache under their home
folder ([references/testing.md](references/testing.md)).

```sh
scripts/test-local.sh
node --test scripts/sign-request.test.mjs scripts/serve-local.test.mjs
```

- Every unit test in `scripts/test-local.sh` and both skill script test suites must pass. Unit tests use stand-ins for
  DNSid lookups and are **Partial** evidence only; never describe them as live Vercel verification.
- A failing case is fixed in the code (guardrail 4): [references/testing.md](references/testing.md),
  [references/troubleshooting.md](references/troubleshooting.md).

### 6. Deploy (approval gate)

Read [references/deployment.md](references/deployment.md). Then, read-only:

1. the effective settings, with the exact values to deploy, quoted (the trust list, and each optional setting the
   user chose, such as `DNSID_SIGNATURE_MAX_AGE_SECONDS=60`); no login needed, and `deploy.sh` runs the same check.
   It prints each setting `(set)` or `(default)`, any `WARNING`, or the validator's error (an unknown `DNSID_` name
   names the nearest setting). Confirm each requested one shows `(set)` with its value: a name without `DNSID_` isn't caught:

   ```sh
   DNSID_TRUSTED_GOVERNANCE='<governance IDs>' <optional settings> node infra/vercel.mjs check
   ```

   A well-formed but wrong ID passes this check and the deploy, and every agent is then refused: compare each ID with
   the `governance ID (gi)` from step 2. That a shortened window is enforced is shown by a unit test
   (`tests/unit/settings.test.mjs`, a 60 s window refusing a signature 120 s old), not yet on a deployment.
2. the login, team and plan, through deployment.md's `whoami` filter ("Ids out of view"); the user logs in, if needed, with
   `npx --yes vercel@65.16.0 login` (never ask for a token);
3. the team's existing projects, so the user sees none of theirs is touched: `project ls`, through the same filters;
4. ask the user about the team's **Deployment Protection** default (deployment.md, "Before any change").

Present the plan, and **wait for explicit approval**:

- one new project with a random name, one production deployment, a public `*.vercel.app` address; every request runs
  the middleware. The deployment gets that address only after it passes its checks at its own URL (behind Deployment
  Protection, reached with a bypass secret `deploy.sh` makes and then revokes);
- the routes made public behind it: Demo Bank's three (`/api/accounts`, `/api/accounts/<id>`, `/api/internal`, with
  synthetic data), and the user's own routes if any were added;
- the settings as the check printed them; if the trust list includes `dnsid-sandbox.io`, that **every sandbox agent**
  gets past the middleware to the API; and any ID not yet checked against an agent of it (step 2);
- the cost (deployment.md, "What gets created") and the commands below.

Then, with the values exactly as checked (the trust list never unset) and the optional settings in the same place:

```sh
DNSID_TRUSTED_GOVERNANCE='<governance IDs>' <optional settings> bash -o pipefail -c 'scripts/deploy.sh 2>&1 | sed -E "s/(team|prj|dpl)_[A-Za-z0-9]+/\1_<id>/g"'
```

It prints the settings again, and succeeds only when an unsigned `GET /api/accounts` is refused
`403 SIGNATURE_INVALID` by the middleware; then it prints the address and the seconds it took. Any other failure:
[references/troubleshooting.md](references/troubleshooting.md); ask the user.

### 7. Test live (approval gate)

```sh
DNSID_AGENT_ID=<agent> DNSID_AGENT_KEY_FILE=<its key file> OTHER_AGENT_ID=<another agent's domain> scripts/test-live.sh
```

- Every case must PASS and the command exit 0; report each as `.deploy/live/report.json` says. `MODE=allow` runs only
  `allow-trusted`. Exit 3 means every case passed but the `decision-records` evidence item failed: a request the
  middleware decided has no decision record tied to it in the logs, or an incomplete one
  ([references/testing.md](references/testing.md), "Live"). Report it as missing evidence: not a pass of that item, not
  a failed case.
- One request by hand ([references/signing.md](references/signing.md); it exits 0 for any answer, read the status):
  `DNSID_AGENT_ID=<agent> DNSID_AGENT_KEY_FILE=<its key file> node scripts/sign-request.mjs --url "https://<project>.vercel.app/api/accounts"`.
- Revocation, only with a disposable agent and approval to revoke it: `MODE=allow`, revoke it in the portal, then
  `MODE=revoked` once a minute until it is refused `NOT_ACTIVE`, for at most 30 minutes (a stopping rule, not an
  expected time; then stop, report and ask). Note the revocation's and the first refusal's times, or claim no time.
- Map the results to [references/acceptance-tests.md](references/acceptance-tests.md).

### 8. Change trust later, or tear down (approval gates)

- **Change a setting, or add the user's routes after a deployed sample** (a recorded deployment stops `deploy.sh`):
  inspect any new identity (step 2), add any routes (own-api.md), then one of deployment.md's two ways ("Change the
  trust list or any setting later"), then step 7 again. In place (the same address; **run on Vercel** on 2026-11-19 to add a
  governance ID, and on 2026-11-30 to add and then remove one and a setting, never with a key pin: deployment.md lists
  what that showed and what it didn't, say both), only the settings that change are
  given; show them with `check --update` (and `scripts/deploy.sh --update --dry-run`), then, with approval and the
  agent of step 7 set (`DNSID_AGENT_ID`, `DNSID_AGENT_KEY_FILE`: an update is promoted only after its signed request
  is let through at the new deployment's own address):
  `<changed settings> bash -o pipefail -c 'scripts/deploy.sh --update 2>&1 | sed -E "s/(team|prj|dpl)_[A-Za-z0-9]+/\1_<id>/g"'`.
  A failed check promotes nothing and deletes the new deployment; a failure after promotion rolls back and says whether
  that was verified: tell the user (each ran once on Vercel on 2026-11-30; a failed promotion and a rollback that fails
  its own check have not).
  That command keeps the replaced deployment's decision records itself, in `.deploy/decisions-<time>.jsonl`, before it
  deletes that deployment: nothing to export first (if it prints `NOT all kept`, tell the user which weren't).
  Or teardown and step 6 again (a new address). One project either way, with Demo Bank's routes.
- **Teardown:** it keeps the decision records it can, then deletes (deployment.md, "Teardown"). Show the user
  `scripts/teardown.sh --dry-run` first; with approval, `scripts/teardown.sh --yes` (off a terminal it needs `--yes`),
  filtered as in step 6. It deletes only the recorded project, once it reads back matching the record (id, name, team,
  owner marker), with its deployments and logs,
  and removes `.deploy/deployment.json` and `.deploy/deploy.json`, so step 7 then finds no deployment. The address may
  still answer for a short while after `Removed project`: send it nothing signed.

### 9. Report the result

Map the evidence to EDGE-01 to EDGE-10 and the Vercel criteria ([references/acceptance-tests.md](references/acceptance-tests.md));
claim no PASS without evidence from the user's deployment. Always state these open items ([references/lifecycle-freshness.md](references/lifecycle-freshness.md)):

- **No replay cache:** a captured request is accepted again within the signature window (the deployment's
  `DNSID_SIGNATURE_MAX_AGE_SECONDS` as the check printed it: 300 s unless shortened). Stopping it needs a nonce store
  shared by every instance.
- **Checkpoints are in memory per instance:** no protection against a log rolling back across a new instance.
- **DNSSEC** is `auto` unless set (the bundled resolvers report UNKNOWN); never describe an ALLOW as DNSSEC-validated.
- **Revocation timing:** a revoked agent is refused once DNSid's status or log shows it, with no redeploy; this
  integration claims no time, and the evidence age limit doesn't bound it.
- **Not covered:** request bodies, Next.js, an origin outside Vercel behind a rewrite, and Vercel's bot protection in
  challenge mode (it would stop agents before the middleware).
- **Hobby** is for personal or non-commercial use only.
- **If the user's API was added** ([references/own-api.md](references/own-api.md)): Demo Bank's three routes are public
  at the same address beside it; if the API already ran in another Vercel project, that project stays reachable
  without the gate until the user retires it; and a trust change (step 8) keeps the address only with `--update`.
