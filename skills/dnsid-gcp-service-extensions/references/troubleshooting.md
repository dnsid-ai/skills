# Troubleshooting

## Google Cloud

| Symptom | What to do |
|---|---|
| `no Google Cloud login` | The user runs `gcloud auth application-default login`. Never ask for a key. |
| `DEPLOY FAILED during: <step>` | Fix the cause printed above it, then run `scripts/deploy.sh` again: it resumes the same deployment (a build already done or running is reused). Or remove everything with `scripts/teardown.sh` (approval gate). |
| `the image build failed` | The build log is at `gs://<deployment>-build/logs/log-<build id>.txt`; its last lines are printed. A failed container check publishes nothing. |
| The wait for the endpoint runs 30 minutes | A new global load balancer can take minutes to serve. The last answer is printed: a TLS failure means the certificate isn't served yet; a 500 means the extension can't reach the verifier; `the authorization policy is not in force yet` means a front end still forwards requests to the API without asking the verifier (the API refuses them: no attestation). |
| `another deploy or teardown … is using this STATE_DIR` | One command at a time per `STATE_DIR`. A lock left by a process that is gone is taken over; one naming no process, or a `.lock.break` left by an interrupted takeover, is refused: remove it once no deploy or teardown runs. |
| `STATE_DIR already holds deployment … in another project or region` | Tear that one down first, or use another `STATE_DIR`. |
| `NOT THIS DEPLOYMENT'S` (teardown or update, nothing removed or applied) | A resource the state names isn't the deployment's (its id, or the name, project or location destroy and apply act on, or its name or label in the project). Stop, show the user the line; never remove anything by hand. |
| `names no account it was made with` (teardown) | A deployment made before recipe 0.1.2. With the user's approval, `scripts/teardown.sh --dry-run --record-account`, then `--record-account --yes`: the account is recorded only if every resource passes. |
| `not run from a terminal, so there is no one to confirm the teardown` | Show the user the `--dry-run`; once they approve, rerun with `--yes`. |
| `the deployment did not answer as expected` (deploy) | A `NOT AS EXPECTED` line above it names the answer. The deployment is unfinished; tell the user, then rerun `scripts/deploy.sh` (it resumes) or tear down. |
| `403` `authority_not_served` | The request was signed for, and sent with, a host the deployment doesn't serve. Sign and send `https://<the endpoint's address>/…`. |
| `TEARDOWN NOT COMPLETE` / `NOT CONFIRMED` | Read what remains, fix it (permissions, a resource in use), run `scripts/teardown.sh` again. |
| `Not inspected (recorded in …)` then `project IAM bindings: could not be listed: …` | The login may not read the project's IAM policy. The teardown completed and confirmed everything else; `last-teardown.json` records the category under `not_checked_after`. The deployment grants nothing on the project; to confirm it, list the policy with a login that may read it. |
| `test-live.sh` exits 4 | A change it made may still be in place; run it again (it restores first), or tear down. |
| `MODE=live` ends `26/30 passed`; `deny-unsigned`, `deny-malformed-signature`, `deny-tampered` and `deny-verifier-down` fail with `Demo Bank's request log did not show the control request … no request served to <agent> is stamped <time> or later` | The log holds no record of the last request yet, as its own clock stamps it. Either Cloud Logging is slower than the wait (rerun with `LIVE_LOG_WAIT_S=300`), or this machine's clock is more than 800 ms ahead of Google's. Check the clock (macOS: `sntp time.google.com` prints the offset in seconds; Linux: `chronyc tracking` or `timedatectl timesync-status`), have the user set it from a time server, and run `MODE=live` again (its own approval). |
| The same four fail with `can't single out the control request: <n> requests served …` or `stamps the only request served … at least <n> ms after the control was answered` | This machine's clock is more than 800 ms behind Google's, or something else is sending signed requests as the same agent during the run. Check the clock as above; make sure nothing else uses the agent against this deployment; run again. |
| After `--update`, the service stage ends `0 added, 2 changed, 0 destroyed` (or more) where the preview named only the verifier | Something on the deployment's resources was changed outside the recipe's scripts and the apply put it back (before recipe 0.1.1, the live tests' own `gcloud` updates did this to both Cloud Run services). Read `<STATE_DIR>/service/apply.log` for what changed and tell the user; then check one signed and one unsigned request (`SKILL.md` step 6). |
| A `403` with a reason code | The verifier's decision; see the reason codes in [architecture.md](architecture.md). |
| A plain `500` | The verifier didn't answer: read the verifier service's startup records (below; `ext_proc_startup_failed` names the setting it refused) and check that it is scaled up. |
| `refusing to UPDATE deployment …` (exit 2) | The deployment exists. Preview with `--dry-run`, and rerun with `--update` only with the user's approval. |
| `refusing to deploy DNSID_DNSSEC_MODE=…` (exit 2) | It would refuse every request. Ask the user; `--confirm-dnssec` only on their decision. |
| `DEPLOY_OUT: deployment … is not confirmed ready` | Readiness didn't pass. Rerun `scripts/deploy.sh` (it resumes). |
| `TRUST: DNSID_TRUSTED_GOVERNANCE is not set …` or `… includes dnsid-sandbox.io …` | Not an error: the deployment will trust every agent of the shared sandbox organization. Confirm that with the user, or set the governance ID they chose. |

**Why was a request refused?** The 403's body is only the reason code. The verifier's record of the request in Cloud
Logging (`"outcome": "deny_submitted"`) has a `diagnosis`: the failure `kind`, the SDK's error `code`, `transient`, the
`state` a status document or the log reported, and the SDK error's message in `detail`, at most 200 characters:

```sh
gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="<deployment>-verifier" AND jsonPayload.event="ext_proc_stream" AND jsonPayload.outcome="deny_submitted"' \
  --project=<project> --freshness=1h --limit=20 --format=json
```

`<deployment>` is `deployment` in `deploy-out.json`. `not_found` (`RecordNotFound`): no `_dnsid` record. `inactive`
(`StatusNotActive`) with `state` `REVOKED` or `RETIRED`: revoked or retired. `untrusted_governance`: not in the trusted
list. `governance_pin_mismatch`: a key pin no longer matches. `unavailable` (`transient`): DNS or the registry didn't
answer. `invalid`: the identity's material didn't verify (`detail` says which). `log_rejected` (`LogError`): the log
didn't establish non-revocation (`detail` tells a logged revocation from stale or invalid evidence). The recipe's
README has the table. The startup records: the same query with `jsonPayload.event="ext_proc_startup_failed"`.

## Local mode

| Symptom | What to do |
|---|---|
| `the dnsid CLI … could not be run` | Install it (`brew install dnsid-ai/tap/dnsid`, or https://docs.dnsid.ai/cli-installation), or set `DNSID_CLI`. |
| `Docker is not running` | Start Docker. |
| `dnsid local up` fails on a port | Another DNSid Local or service holds 7753, 7755 or 443. Stop it (`dnsid local down` in its state), or set `DNSID_LOCAL_DNS_PORT` and `DNSID_LOCAL_REGISTRY_PORT`; the HTTPS proxy must stay on 443. |
| `DNSid Local's DNS did not publish …` | Run `make bootstrap` again. |
| `… was not created by this local mode` | `DNSID_GCP_LOCAL_HOME` points at someone else's directory; choose another. Never delete it. |
| `verify failed` | Read the `got:` line under the failed check and `<home>/run/stack.jsonl` (the verifier's decisions, Demo Bank's requests, the edges' outcomes). |
| `interrupted` | Run the same target again, or `make clean`. |

## Signing a request by hand

`scripts/live/request.ts` sends one request against a deployment and says whether the answer is the expected one
(`unsigned`, `signed`, `tampered`, `forged`, `claim <agent>`, `revoked`, `status <agent>`), with `DEPLOY_OUT`, `DNSID_AGENT_ID` and
`DNSID_AGENT_KEY_FILE` set as for the live tests; it never prints the key or a signature. `status <agent>` checks
that the agent is **REVOKED**: for an ACTIVE agent it prints `✗ UNEXPECTED: expected <agent> is REVOKED` and exits 1.
To check a healthy agent, use this skill's `scripts/inspect-identity.sh`.

It and the live tests sign with the SDK's RFC 9421 profile (`scripts/live/signer.ts`): covered components `@method`, `@authority`,
`@target-uri`, with `keyid` and `created`. Sign for the exact URL that will be sent
(`https://<address>/accounts`), send it within 300 s, and don't sign headers the load balancer adds.
