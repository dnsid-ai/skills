# Troubleshooting

Every refusal names its layer: the middleware's has `X-DNSid-Decision: deny` and `{"denied_by":"dnsid-edge","reason":…}`,
Demo Bank's has `X-Demo-Bank: 1` and `"denied_by":"demo-bank"`, and anything with neither is Vercel's own answer. The
middleware's log line for the request (`"event":"dnsid.authorization"`, the decision record) adds the SDK code and
reason; it never holds a header, a signature or a key, and no logging that would should be added.

## Decision records

One JSON line per decision: `decision`, `code`, `sdkCode`, `reason`, `signer`, `governanceId`, `route`, on ALLOW
`freshnessTime`, `freshnessAgeMs`, `loggedState` and `completenessMode`, `elapsedMs`, `node` and `requestId` (Vercel's
`x-vercel-id`). Read them with the user's login: this prints each record of the recorded deployment whole, with no id,
so it needs no filter (the time is optional, default an hour ago; run on Vercel on 2026-11-19):

```sh
node infra/vercel.mjs logs <ISO time>
```

Teardown keeps them first (it deletes the project's logs), and `scripts/deploy.sh --update` keeps those of the
deployment it replaces. `scripts/test-live.sh` reads them the same way, ties each to its request by the request's own
id, and adds each case's records to `.deploy/live/report.json` (`decisions`, `decision_records`); one missing or
incomplete is exit 3 with every case passed. On the reference's 2026-11-19 runs they matched every request the
middleware decided (exit 0); before that day's fix, every refused request and no allowed one (exit 3). Cite only
what a report has. See `src/authorize.mjs` and `docs/security-model.md` in the recipe for every reason code and its SDK causes.

## Symptoms

| Symptom | Likely cause | Fix |
|---|---|---|
| `Not logged in to Vercel` from `deploy.sh` | No CLI login | `./node_modules/.bin/vercel login` (or `VERCEL_TOKEN` when automated) |
| `The Vercel login has no active team` | No team selected | `./node_modules/.bin/vercel switch` |
| 401, or a redirect to `https://vercel.com/`, with no `X-DNSid-Decision` | Deployment Protection covers production domains | Standard Protection or None for the project |
| Agents challenged before the middleware | Bot protection in challenge mode | A WAF rule that skips it for the protected routes |
| `Invalid configuration: … Nothing was created.` from `deploy.sh` | A setting failed validation (empty or reserved `DNSID_TRUSTED_GOVERNANCE`, a pin for an untrusted ID, a value past a cap) | Fix the value with the user; nothing exists to clean up |
| Every request `INTERNAL` | Configuration refused (a deployment made without `deploy.sh`'s check, or with no trust list) or `@dnsid-ai/transport` missing | Read the decision record's `reason`; fix the input, `npm ci`, teardown and deploy |
| `GOVERNANCE_REJECTED` on the ordinary route | The agent's governance isn't trusted, or its entity key doesn't match a pin (the record's `reason` shows the observed thumbprint) | With approval: `scripts/deploy.sh --update` with it in `DNSID_TRUSTED_GOVERNANCE` (or the pin corrected; same address: run on Vercel to add a governance ID, on 2026-11-19 and 2026-11-30, never with a pin), or teardown, then deploy (a new address) |
| Every signed request `IDENTITY_UNVERIFIED`, record `sdkCode` `DNSSECFailed` | `DNSID_DNSSEC_MODE` is `validated` or `required`, which refuse every agent (configuration.md) | With approval, `scripts/deploy.sh --update --remove DNSID_DNSSEC_MODE` (`--remove` ran on Vercel once, on 2026-11-30, for `DNSID_SIGNATURE_MAX_AGE_SECONDS`), or teardown and deploy without it |
| `ROUTE_NOT_ALLOWED` | Not the canonical spelling (case, `%`, trailing `/`) | Send the exact path |
| `SIGNATURE_INVALID` for a fresh signature | The signed host or URL differs from the request (proxy, port, query order) | Sign exactly what you send |
| `TIMEOUT` | DNS, status or log slower than 5,000 ms | Retry; check the agent's hosts |
| `NOT_ACTIVE` while the registry status is ACTIVE | The C2SP log already records the revocation or retirement | The identity is revoked; use another agent |
| `LIFECYCLE_UNVERIFIED` or `EVIDENCE_STALE` | Log unreachable, or evidence older than the evidence age limit (300 s by default) | Check the managed log's reachability; the check fails closed by design |
| Build fails on Node.js 26 | `engines.node` missing | Keep `"node": "24.x"` |
| `Couldn't confirm the name … is free` | The CLI's API answer couldn't be read | Check the CLI version (65.16.0) and login; nothing was created |
| `inspect-identity.mjs`: `NOT VERIFIED (RecordNotFound)` | No `_dnsid` record under that name | Check the agent's domain; it can't sign until its identity is published |
| `inspect-identity.mjs` exits 1 after a verified identity | The logged lifecycle state isn't ACTIVE, or the log couldn't be checked | Don't sign as it; a revoked agent is refused `NOT_ACTIVE` by design |
| `scripts/test-live.sh`: `No deployment found at …` | No `.deploy/deploy.json`: nothing deployed from this clone, or it was torn down (teardown removes the file) | Step 6 again, with approval; never recreate the file by hand |
| The address still answers after teardown printed `Removed project` | Vercel stops serving it a little later (404 `DEPLOYMENT_NOT_FOUND` from 16 s and 39 s in two runs) | Nothing to remove; send it no signed request |
