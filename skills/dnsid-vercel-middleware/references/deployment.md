# Deployment and teardown

The recipe deploys with the **Vercel CLI 65.16.0**, pinned as a devDependency and run from `node_modules`, with the
user's own login. There is no Terraform and no state outside `.deploy/`. Run everything inside the recipe clone, and
only after the user's explicit approval (SKILL.md, guardrail 7).

## Before any change

1. Show the effective settings with `node infra/vercel.mjs check` (SKILL.md step 6; no login needed), so the user
   sees them before approving. `deploy.sh` runs the same check before anything is created, but only the user can tell
   whether a well-formed ID is the right one.
2. `./node_modules/.bin/vercel login` (once, by the user). The team active in that login is where everything is created;
   `./node_modules/.bin/vercel switch` changes it. Never ask for a token in the conversation; in automation the CLI reads
   `VERCEL_TOKEN` from the environment.
3. Read-only checks, through the filters in "Ids out of view" below (they keep the team, project and deployment ids
   out of what you read): `./node_modules/.bin/vercel whoami --json` (in `team` the team deployed to, as `infra/vercel.mjs`
   reads it; the filter prints only `team.slug` and `team.plan`), and `./node_modules/.bin/vercel project ls` (the team's existing
   projects, so the user can see nothing of theirs is touched).
4. Ask about the team's **Deployment Protection** default. If it covers production domains, `deploy.sh` stops on a
   401 ("Vercel answered 401 before the middleware"), or after 5 minutes on a 302 to `https://vercel.com/` ("No 403
   SIGNATURE_INVALID … (last answer 302)"). The user sets the project to Standard Protection (or None) or tears down.

## Ids out of view

`whoami --json`, `project ls`, `deploy.sh` and `teardown.sh` print the Vercel team, project and deployment ids
(SKILL.md, guardrail 6). Run them through these filters, and name the team by its slug and the project by its name or
address:

- the login, team and plan: `./node_modules/.bin/vercel whoami --json | node -e 'const w=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(w.loggedIn===false?"not logged in":"team: "+(w.team?.slug??"(none)")+", plan: "+(w.team?.plan??"(not shown)"))'`
  (`team.slug` is the team deployed to, as `infra/vercel.mjs` reads it, and `team.plan` its plan: it printed
  `plan: pro` on the reference's team, 2026-11-19; no other value has been seen);
- the team's projects: `bash -o pipefail -c './node_modules/.bin/vercel project ls 2>&1 | sed -E "s/(team|prj|dpl)_[A-Za-z0-9]+/\1_<id>/g"'`;
- any other command: `bash -o pipefail -c '<command> 2>&1 | sed -E "s/(team|prj|dpl)_[A-Za-z0-9]+/\1_<id>/g"'`,
  which keeps the command's exit code;
- the address: `node -p 'require("./.deploy/deploy.json").endpoint'`; never print `.deploy/` files whole (they record
  the ids; they are git-ignored).

## What gets created

| Resource | Notes |
|---|---|
| One Vercel project with a random name (`dnsid-vercel-<random>`) | Created through `vercel api /v11/projects`: a 200 returns its id, a 409 means the name is someone else's and a new name is tried |
| One production deployment | `vercel deploy --prod --project <id>` with `--env NAME=value` for each setting that is set; Vercel installs the locked dependencies and builds on Node.js 24.x. What is uploaded: `.vercelignore` in `architecture.md` |
| A default `<project>.vercel.app` production domain | No DNS change, no custom domain, no firewall rule |

Cost: on Hobby, within its included usage (1,000,000 invocations, 4 active CPU-hours a month); Hobby is personal or
non-commercial use only (Vercel Terms §4, 2026-10-19). On a paid team it counts against the plan, billed past what it
includes: no figure here; cite vercel.com/pricing. The plan is what the `whoami` filter above printed (`deploy.sh`
prints it too, but only once it runs, after approval).
**Every request, refused ones included, runs the middleware**, and the address is public: tear it down after.

## Deploy (approval gate)

SKILL.md step 6's command, with the values the check showed, quoted; always pass the approved trust list, so the
default's notice (`references/configuration.md`) never appears. In order:

1. the trust notice, if the variable is unset; Node.js 24.x is checked;
2. **the configuration is validated** exactly as the middleware will and every setting printed (the check above): an
   invalid value or an unknown `DNSID_` variable stops it with `Nothing was created.` before any Vercel command;
3. `npm ci`; a deployment already recorded in `.deploy/deployment.json` stops it (SKILL.md step 8);
4. `vercel whoami --json` gives the team (later commands pass `--scope <team id>`); the state file is written
   **before** the project is created and its id recorded; the deployment is made;
5. the deployment is made **without the production address** and checked at its own URL first, in its own decision
   records (through Deployment Protection's bypass secret, which it makes and then revokes): an unsigned
   `GET /api/accounts` must be refused **403 `SIGNATURE_INVALID` by the middleware** (anything else is a failure; a
   deployment that fails there is deleted and never gets the address). Then it is promoted and checked again at the
   production address, and it prints the address and the seconds since it started.

It prints the team and project ids on the way (the filter shows `team_<id>`, `prj_<id>`; the exit code is the
script's) and records them in `.deploy/` (git-ignored). Recorded: 66 s on 2026-11-30 (staged, with a signed check); before deploys were staged, 26 s and 27 s on 2026-11-22, 22 s on 2026-11-19, 24 s, 27 s and 24 s on 2026-11-18
and 23 s on 2026-11-17, dependency install included; one observation each, not a guarantee.

## Change the trust list or any setting later (approval gate)

The settings are the deployment's environment, fixed when it is made; so are the code and routes. Two ways, each
with approval:

- **In place, same address.** Run on Vercel on 2026-11-19: a second governance ID added. It exited 0, working in 27 s
  at the same address; the agent was still allowed, an unsigned request still refused, and all 23 live cases passed
  again. On 2026-11-30, on one deployment: a governance ID and a setting added, then both removed
  (`--remove`); a candidate refused at its own URL, never promoted and deleted; and one that failed at the production
  address, rolled back, the rollback checked, then deleted. **Not shown on Vercel** (stand-in CLI tests only): an agent
  of an added organization allowed, an update that sets or changes a key pin, an agent whose entity key doesn't match
  a pin refused, a failed promotion, a rollback that fails its own check. Tell the user both. It starts from the recorded
  settings and changes only those set now, or removed with `--remove <setting>`; it refuses an unreadable record. Show
  the user the change first (read-only), then, with approval, run it filtered as in "Ids out of view":

  ```sh
  DNSID_TRUSTED_GOVERNANCE='<new list>' node infra/vercel.mjs check --update
  DNSID_TRUSTED_GOVERNANCE='<new list>' bash -o pipefail -c 'scripts/deploy.sh --update 2>&1 | sed -E "s/(team|prj|dpl)_[A-Za-z0-9]+/\1_<id>/g"'
  ```

  Each setting is printed kept, changed or removed. The code deployed is the clone's as it is now; ready only when the
  unsigned refusal is in its own decision records. Then **the update keeps the replaced deployment's decision records
  itself**, id-free in `.deploy/decisions-<time>.jsonl` (it prints `Kept N decision records of the 1 deployment(s)`
  and the file; it tries 2 minutes, then says which weren't kept), and deletes that deployment with its logs: there
  is nothing to export first. At any other time, `node infra/vercel.mjs logs <ISO time>` prints the serving
  deployment's records. The update now deploys without the production address, checks the new deployment at its own
  address (an unsigned and a no-route request refused, the agent's signed request let through, each in its own
  decision records), promotes it, checks it again and rolls back on a failure; it needs `DNSID_AGENT_ID` and
  `DNSID_AGENT_KEY_FILE` (or `--without-signed-check`), and `--dry-run` lists what it would delete. Run on Vercel on
  2026-11-30 as above: tell the user what it printed. After a successful update, rollback is
  manual, from `history`. Live tests again.
- `scripts/teardown.sh`, then `scripts/deploy.sh`, then the live tests again: what has run on Vercel every time. The
  address changes; tell the user anything that called the old one must change. Teardown keeps the records first (below).

## Teardown (approval gate)

Teardown deletes the logs, and the decision records with them: it keeps those of every deployment the state records (one an update deleted has its own file, kept by that update)
id-free in `.deploy/decisions-<time>.jsonl`, trying 2 minutes; if it can't it says which weren't kept and deletes anyway (`--require-logs` deletes nothing then; tell the user what wasn't kept):

```sh
bash -o pipefail -c 'scripts/teardown.sh --dry-run 2>&1 | sed -E "s/(team|prj|dpl)_[A-Za-z0-9]+/\1_<id>/g"'
bash -o pipefail -c 'scripts/teardown.sh --yes 2>&1 | sed -E "s/(team|prj|dpl)_[A-Za-z0-9]+/\1_<id>/g"'
```

The dry run first (show the user what would go), then, with approval, `--yes`: off a terminal teardown refuses
without it. Before any delete it reads the project back and deletes nothing unless its id, name, team and owner marker
match the record (stand-in tests only; it names what didn't match and keeps the state: tell the user). A recorded id
that answers 404 keeps the state too: teardown names the project if it finds it by name with the marker, or says it is
gone; only `--forget-missing`, with the user's approval, then removes the state.

It says what goes, then deletes the **recorded project id only** (all its deployments, environment variables and
logs), confirms Vercel's API then answers 404 for the project, and removes `.deploy/deployment.json` and
`.deploy/deploy.json` (the kept records and `.deploy/live/` stay). `scripts/test-live.sh` then stops
(`No deployment found`). **That 404 is not the address's:** the address answered the middleware's 403 for 11 s and 27 s
after `Removed project` in two runs (2026-11-19), then 404 `DEPLOYMENT_NOT_FOUND`. Teardown says so; send the address
nothing signed once it is torn down. Run again, it finds nothing to do. It never deletes a
project by name; after an interrupted deploy it deletes the recorded name only if created at or after the deploy's start
and carrying its marker (`infra/ownership.mjs`; stand-in tests only), else names it and keeps the state: tell the user.
