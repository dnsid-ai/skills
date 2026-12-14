# The local mode (DNSid Local)

`make bootstrap`, `make run`, `make verify`, `make clean`, all through `node local/recipe.ts <target>`. Needs Docker,
the `dnsid` CLI and Node.js 24.22.3+; no cloud account.

## What each target does

- **bootstrap**: `dnsid local up --zone test --state <home>/registry`; issues `alice.test`; issues then revokes
  `bob.test`, each with `dnsid local agent ensure --state … --upstream http://127.0.0.1:9 <fqdn> -- dnsid …`; waits
  until DNSid Local's DNS publishes their `_dnsid` records. Progress is recorded, so a rerun skips what is done.
- **run**: reads `dnsid local env --format json` and passes exactly five settings to the request path
  (`DNSID_LOG_POLICY_URL`, `DNSID_DNS_SERVER`, `DNSID_CA_BUNDLE`, `DNSID_PRIVATE_HOSTS`, `DNSID_GOVERNANCE_ID`), each
  validated by `local/settings.ts`; starts `local/stack.ts` in the background and waits for its `ready.json`. A running
  one is reused.
- **verify**: sends the cases through the edges with `local/client.ts`, signing as each agent under
  `dnsid local agent ensure … -- node local/client.ts …` with its DNSid Local key, and checks nine outcomes, including
  Demo Bank's own records of what reached it. Exits nonzero on any miss and prints this mode's container logs
  (credential-like lines withheld).
- **clean**: stops the request path (only if the recorded process is really it), runs
  `dnsid local reset --hard --state <home>/registry`, removes `<home>`. Safe after a partial start, an interruption, or
  twice.

`<home>` is `${XDG_STATE_HOME:-~/.local/state}/dnsid-gcp-service-extensions/local`, or `DNSID_GCP_LOCAL_HOME`; it must
be outside the repository and is marked as this mode's by `owner.json`. The user's default DNSid Local
(`~/.dnsid-local`) is never touched. Of the caller's `DNSID_*` variables, only `DNSID_LOCAL_IMAGE`,
`DNSID_LOCAL_REGISTRY_PORT` and `DNSID_LOCAL_DNS_PORT` reach the CLI.

## The request path

One process on 127.0.0.1: Demo Bank; two verifiers (the production `src/` service with the DNSid Local backend), one
trusting DNSid Local's governance and one trusting only a governance no identity uses; two local edges (HTTPS) in front
of them. The local edge (`local/edge.ts`) is a **forwarding harness, not Google's load balancer or Envoy**: it sends
each request's headers to the verifier as one ext_proc message with a 3,000 ms deadline, answers a denial with the
verifier's 403, forwards a continuation to Demo Bank with the header changes applied, and answers 500 when the
verifier doesn't answer.

## Expected outcomes

| Case | Expected |
|---|---|
| unsigned | 403 `signature_missing` |
| `alice.test` signed GET | 200, Demo Bank's data with `alice.test` and DNSid Local's governance as the caller |
| `alice.test` signed HEAD | 200, no body |
| tampered (signed for one query, sent with another) | 403 `signature_invalid` |
| forged `x-dnsid-*` headers on a signed request | 200; Demo Bank sees only the verified identity |
| `alice.test` through the untrusted edge | 403 `governance_not_trusted` |
| revoked `bob.test` | 403 `identity_inactive`, `identity_invalid` or `lifecycle_not_established`: whichever check sees the revocation first (with SDK 0.37.0 the identity stage's log read refuses a REVOKED history as `identity_invalid`) |
| Demo Bank’s allowed requests | exactly three served records, all with the verified agent and governance ID |
| Refused requests | no records at Demo Bank during the unsigned and revoked-agent checks |

## What a local pass does not show

Anything Google's load balancer does (request fidelity, end-of-stream signalling, redirects, the 500 on a verifier
failure, the timeout), Cloud Run ingress, the authorization policy's coverage, the image build, and timings. Say so
whenever reporting a local result.
