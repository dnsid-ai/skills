# Testing and acceptance

## Local (no cloud, no credentials)

`scripts/test-local.sh` installs the pinned dependencies, type-checks, runs every unit and local test, validates both
Terraform stages (`fmt`, `validate`, `terraform test` with mock providers) and lints the shell scripts. It covers:

- each verifier stage on real SDK verification against offline test identities and a test C2SP log: valid; unsigned,
  malformed, tampered, expired and future-dated signatures; another identity's `keyid`; untrusted governance; revoked
  and retired identities; missing, stale (over 300 s), future-dated and tampered log evidence; DNS, key, status and log
  outages and slowness past the budget; replay within the window (accepted, the documented limitation);
- the ext_proc wire format, the gRPC service (deadlines, cancellation, message limits, shutdown), Demo Bank, and the
  two joined by a forwarding harness;
- the local mode on a DNSid Local look-alike and its lifecycle against simulated `dnsid` and `docker` commands;
- `deploy.sh` and `teardown.sh` against simulated `gcloud` and `terraform`, and every live case against a fixture edge
  and a simulated cloud.

All must pass. A failure is fixed in the code or the fixture, never by changing the expectation. A test that fails
once and passes when `scripts/test-local.sh` is run again is reported as it happened, with both runs: never as a pass
alone, and never retried until it passes.

## Getting the exact versions

Node.js 24.22.3 (`.nvmrc`; any 24.x from 24.22.3 is accepted) and Terraform 1.17.2 or later, below 2.0
(`infra/*/versions.tf`). The user installs them; ask first. In the recipe directory:

- **nvm:** `nvm install` (reads `.nvmrc`). **fnm:** `fnm install 24.22.3 && fnm use 24.22.3`. Both install Node.js
  only: Terraform comes from mise or a download, below.
  **mise:** `mise use node@24.22.3 terraform@1.17.2` (writes a `mise.toml`; keep it out of commits).
- **Neither:** download into a folder of their choice and put its binaries first on `PATH` for the session:
  - Node.js: `https://nodejs.org/dist/v24.22.3/node-v24.22.3-<os>-<arch>.tar.gz`, with `<os>` `darwin` or `linux`
    and `<arch>` `arm64` or `x64`; `bin/` holds `node` and `npm`. Checksums: `SHASUMS256.txt` in the same folder.
  - Terraform: `https://releases.hashicorp.com/terraform/1.17.2/terraform_1.17.2_<os>_<arch>.zip`, with `<arch>`
    `arm64` or `amd64`; one `terraform` binary. Checksums: `terraform_1.17.2_SHA256SUMS` in the same folder.
  - Then `export PATH="<node folder>/bin:<terraform folder>:$PATH"`, and check `node --version` and
    `terraform version`.

`fnm use` and `export PATH` last for one shell: a tool that starts a new shell for each command repeats them in each.

These are the tools' own install routes; the recipe's tests don't exercise them. An unsupported Terraform stops
`scripts/test-local.sh` at once with `unsupported Terraform: found …`; another Node.js stops `npm ci` with
`EBADENGINE`.

## Live (against a deployment)

```sh
DEPLOY_OUT=<deploy-out.json> DNSID_AGENT_ID=<agent> DNSID_AGENT_KEY_FILE=<private key file> \
  OTHER_AGENT_ID=<another agent, MODE=live only> MODE=<live|allow|revoked> scripts/test-live.sh
```

The key file is a private JWK or a PKCS #8 PEM; it is never printed. `LIVE_OUT` (default `live-out/` beside
`DEPLOY_OUT`) receives `report.json`: `{"cases": [{"id", "edge", "expect", "got", "pass", "detail", "ms"}]}`.

The cases, the criterion each is evidence for and what each expects are in
[acceptance-tests.md](acceptance-tests.md).

`MODE=live` runs every case but `deny-revoked`; `MODE=allow` only `allow-trusted`; `MODE=revoked` only `deny-revoked`.
For `MODE=revoked`, `DNSID_AGENT_ID` is the revoked agent and `DNSID_AGENT_KEY_FILE` that agent's own key file:
`DNSID_AGENT_ID="$DNSID_REVOKED_AGENT_ID" DNSID_AGENT_KEY_FILE="$DNSID_REVOKED_AGENT_KEY_FILE" MODE=revoked
scripts/test-live.sh`, with the names `node scripts/live/request.ts revoked` reads (`SKILL.md` step 7).

### Reading the results honestly

- A case passes only on its full evidence (the edge's answer **and** the API's log where required). A 403 alone never
  proves an allowed request works; a verifier refusal for a revoked agent is evidence of revocation only with the
  source behind its reason showing REVOKED: the status document, or the agent's authenticated log history when the log
  check refused first (a retired agent, a tampered log or an unreadable one get the same refusals).
- The EDGE-02 denials, `deny-untrusted-governance`, `deny-verifier-down`, `verification-timing` and
  `deny-forged-identity` need the deployment's login (Cloud Logging and the changes). Without it they fail and say so;
  report them as not run, not as passed.
- The EDGE-02 denials and `deny-verifier-down` are judged in the API's request log, which Google's clock stamps, while
  each case's start and end are this machine's. A control request sent last measures the difference, and each case's
  detail gives the window that was read on the log's clock (`read from <time> to <time> on the log's clock (the log's
  clock minus this machine's: <min> to <max> ms, …)`). A clock within 800 ms of the log's is allowed for. If these four
  fail on a line about `the control request`, the edge's answers were still the expected ones, but the evidence that
  the API was not invoked is missing: report them as failed, with the line, and see
  [troubleshooting.md](troubleshooting.md). Never count them as passed from the edge's answers alone.
- `deny-revoked` for an agent revoked in the portal reads `403 identity_inactive status=REVOKED log=unknown`: the
  status document is the evidence; the log history is not read for such an agent
  ([lifecycle-freshness.md](lifecycle-freshness.md)). Report the log path as not shown.
- The changing cases record the change in `LIVE_OUT/pending-restore.json` before making it and remove the record only
  once the restoration is confirmed in the changed service's configuration and at the edge. If `test-live.sh` exits 4,
  a change may be left in place: run it again (it restores first), or tear down.
- Revocation timing: one observation, never a guarantee, given once in `SKILL.md` (Evidence status). The time from
  revoking to the first refusal depends on the registry, the hosted status document's cache (observed `max-age=300`)
  and the log.
