# Testing

## Layers

| Layer | Command (in the recipe clone) | Needs | Proves |
|---|---|---|---|
| Fixture | `npm test` (inside `scripts/test-local.sh` / `make test`) | Node.js 24.x, npm, OpenSSL | decision logic, request shape, routes, configuration, outbound guards, revocation, and assurance; real signatures and the SDK's real signature verification, stand-ins for DNSid. At most **Partial** evidence |
| Live | `scripts/test-live.sh` | a deployment, an agent and its key file, a second real, ACTIVE agent's domain | everything between the caller and Demo Bank on Vercel |
| The skill's scripts | `node --test scripts/sign-request.test.mjs scripts/serve-local.test.mjs` (after copying the skill's `scripts/*.mjs` into the clone's `scripts/`) | OpenSSL | `sign-request.mjs` signs a GET and a HEAD that the SDK verifies, sends the path exactly as given, prints of a JSON answer only its marker fields (who refused and the reason code, or the agent answered), prints no key, signature or query, of a redirect only its origin and no body of a redirect or HTML page, refuses bad input before signing, and names why a connection failed; `serve-local.mjs` serves the recipe's middleware and handlers from the upload alone (unsigned and other spellings refused, a signed request answered by Demo Bank, also with the first organization pinned, and refused `IDENTITY_UNVERIFIED` under `DNSID_DNSSEC_MODE=required`, as deployed; its certificate names its curve, so macOS's curl accepts it); its `--check` names a variable the uploaded code reads that a deployment won't set, and prints the effective settings and fails on an invalid setting or an unknown `DNSID_` variable, code outside the upload or another handler form, and a port in use stops it with a plain message |
| The user's routes, locally | `scripts/serve-local.mjs` and the checks in `references/own-api.md` step 6 | OpenSSL | the user's routes behind the real middleware, with a stand-in DNSid agent: not a real identity, nor Vercel's own handling of a path |

## Local (no account)

Needs Node.js 24.x, npm and OpenSSL. The fixture tests need no cloud account or external service; installing
dependencies requires package-registry access or a populated cache. Running the pinned Vercel CLI writes its config,
telemetry and builder cache under the user's home folder; tell the user before running Vercel CLI commands.

`scripts/test-local.sh` (and `make test`) runs `npm ci` followed by `npm test`: real Ed25519 signatures and the SDK's
`verifySignedHttpRequest`, with stand-in identity and lifecycle resolvers covering routes, request shape, tampering,
expiry, governance per route, lifecycle and freshness decisions, deadline handling, start-up failures, header
replacement, Demo Bank entitlements, configuration, lockfile pins, and SDK outbound guards. Fixture results are at most
**Partial** evidence; live end-to-end verification runs via `scripts/test-live.sh` against your deployment.

## Live

After `scripts/deploy.sh` (it writes `.deploy/deploy.json`; teardown removes it, and without it this stops, exit 2):

```bash
DNSID_AGENT_ID=<agent domain> DNSID_AGENT_KEY_FILE=<private key file> OTHER_AGENT_ID=<another agent> scripts/test-live.sh
```

`MODE=live` runs every case below but `deny-revoked`, and needs `OTHER_AGENT_ID`; `MODE=allow` only `allow-trusted`; `MODE=revoked` only
`deny-revoked`; another `MODE` stops. Before any request, `MODE=live` verifies `OTHER_AGENT_ID` read-only as a real, ACTIVE
identity other than `DNSID_AGENT_ID`, trusted under the deployment's recorded settings (pins too), with no key of the signing key's id, or stops (exit
2, "No request was sent."): ask for a second real agent; never an invented name. The report is `.deploy/live/report.json`,
kept per run as `report-<mode>-<time>.json`, redacted. After the cases it reads
the middleware's decision records from the deployment's logs (needs the Vercel login) and adds them per case:
`decisions` (decision, code, SDK code, route, logged state, evidence age, time, Node.js version) and
`decision_records` ("N of M decided requests"). A record is tied to its request by the request's own id, the last
`::` segment of `x-vercel-id`. The report's `decision-records` evidence item, apart from the cases, fails when a
request the middleware decided has no record tied to it, or an incomplete one (exit 3 if every case passed; exit 0
only when the cases and this item pass); where a record exists,
`deny-other-identity` must show `KeyNotFound` (the other agent) and `RecordNotFound` (the invented name). Requests go out with `node:https` and `node:http2`, paths
exactly as written. Only the two path-variant cases (`deny-bypass-path-variants`, `deny-bypass-restricted-signed`)
follow one same-host HTTPS platform redirect and judge its destination; no other redirect is followed.

| Case | Passes only with |
|---|---|
| `allow-trusted` | Demo Bank 200 listing only the agent's derived account |
| `deny-unsigned`, `deny-malformed-signature`, `deny-tampered`, `deny-expired-signature` | middleware 403 `SIGNATURE_INVALID` |
| `deny-other-identity` | middleware 403 `IDENTITY_UNVERIFIED` or `SIGNATURE_INVALID`; with a decision record, `IDENTITY_UNVERIFIED` from `KeyNotFound` / `RecordNotFound` |
| `deny-untrusted-governance` | middleware 403 `GOVERNANCE_REJECTED` on `/api/internal` |
| `deny-bypass-restricted-signed` | middleware 403 `ROUTE_NOT_ALLOWED` (`GOVERNANCE_REJECTED` only for a dot-segment spelling that URL parsing resolves to `/api/internal`), or platform 400/404, directly or after one platform redirect on the same host (Vercel answered `//` with 308), followed signed |
| `deny-bypass-path-variants` | middleware 403, or platform 400/404, directly or after one platform redirect on the same host |
| `deny-bypass-deployment-url` | middleware 403, or platform 401 or a redirect to `https://vercel.com/` (Deployment Protection's login); the listing (needs the Vercel login, every page) shows no other deployment: an update deletes the one it replaced |
| `deny-bypass-internal-headers` | middleware 403 `SIGNATURE_INVALID` |
| `deny-bypass-http` | platform redirect to the same https URL, or middleware 403 |
| `deny-cache-reuse` | the allowed request, then three middleware 403 `SIGNATURE_INVALID`, none cached |
| `deny-body-on-get` | middleware 403 `REQUEST_UNSUPPORTED`, or platform 400 |
| `deny-duplicate-signature`, `deny-method` | middleware 403 `REQUEST_UNSUPPORTED` |
| `deny-not-entitled` | Demo Bank 403 `NOT_ENTITLED` |
| `strip-spoofed-identity-headers` | Demo Bank 200 echoing only the verified agent |
| `replay-within-window` | Demo Bank 200 twice (the documented limitation) |
| `fidelity-http1`, `fidelity-http2`, `fidelity-query-order` | Demo Bank 200 |
| `fidelity-escaped-path` | middleware 403 `ROUTE_NOT_ALLOWED` |
| `deny-revoked` | middleware 403 `NOT_ACTIVE` |

## Rules for agents

- A skipped suite isn't a passing one: report it skipped, with the reason it printed
  (`SKIPPED: the DNSid Local suite did not run: …`).
- Never change an oracle or an expected code to match a weaker answer. A different refusal code than expected is a
  finding to investigate, even though it is still a 403.
- A 403 is never evidence that an allowed request works: `allow-trusted` needs Demo Bank's 200.
- Report each live case as `report.json` says, for the deployment it ran against.
- Cite a decision record (SDK cause, evidence age) only from a report that has it. In the reference's 2026-11-19 runs
  the report has one for every request the middleware decided, and the command exited 0. Before that day's fix it
  exited 3 with every case passed: the last 2026-11-18 run has a record for every refused request and none for an
  allowed one, the earlier runs none. A run that exits 3 naming exactly the cases Demo Bank answers (`allow-trusted`,
  `deny-not-entitled`, `replay-within-window`, `fidelity-http1`…) comes from a recipe copy older than that fix: say
  so, don't call it a pass.
