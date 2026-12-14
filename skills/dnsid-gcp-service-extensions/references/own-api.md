# Putting your own API in place of Demo Bank

Only the unmodified Demo Bank configuration has been tested: Demo Bank behind the load balancer the recipe creates,
live on 2026-11-14, 2026-11-16, 2026-11-18, 2026-11-19 and 2026-11-22. None of the changes below (another API, another path, an existing load balancer)
has been built or tested. Say so to the user, and test the adapted recipe again from `SKILL.md` step 2.

**The trusted list must be set for the adapted copy.** DNSid shows who an agent is and which organization answers for
it; which agents may call the API is the API's owner's decision, so ask the user which governance IDs to trust and
deploy with `DNSID_TRUSTED_GOVERNANCE` set to them. The sandbox default (`dnsid-sandbox.io`, every agent of the shared
sandbox organization) is only for the sample Demo Bank as shipped: for a copy whose Demo Bank files or image build
differ, `scripts/deploy.sh` refuses (`DNSID_TRUSTED_GOVERNANCE is required: this copy doesn't build the sample API as
shipped`) and creates nothing. No code changes for the trust itself. That check looks only at Demo Bank's built files
(`demo-bank/Dockerfile`, `.dockerignore`, `package.json`, `server.ts`) and the `build-origin` step of
`cloudbuild.yaml`: an adaptation made anywhere else (Terraform pointing the origin elsewhere, another image, a
changed verifier) still gets the sandbox default when the variable is unset. Set `DNSID_TRUSTED_GOVERNANCE` for any
adapted copy; don't rely on the refusal.

**The verifier serves only the deployment's own address.** `DNSID_SERVED_AUTHORITIES` (required; `src/settings.ts`)
lists the authorities a signed request may name; `infra/service/main.tf` sets it on the verifier to the load balancer's
reserved address (`var.address`), the one the certificate is issued for and every client sends as `Host`. The URL map
sends every `Host` to the API, and the signature covers only the authority the agent chose, so without this list a
request an agent had signed for another API, sent here with that API's host, would verify and be served; with it, it
is refused with 403 `authority_not_served` before its signature is checked (`tests/unit/forwarding.test.ts`, "a
signature made for another host"). Keep the setting when adapting the recipe. An adapted copy reached by its own
domain name (with its own certificate: not supported by the recipe, see the decisions at the end of this page) sets
the value to that name in `google_cloud_run_v2_service.verifier`'s `env` and changes the assertion in
`infra/service/tests/service.tftest.hcl`; listing a host the deployment doesn't answer for undoes the protection. The
readiness check and the live tests send the address as `Host` (`scripts/live/http.ts`, `authorityOf`), so it must
stay in the list.

## First: which case is it?

Ask the user before changing anything:

- **The API's source, built by the recipe as a new Cloud Run service** (its directory and its language and runtime):
  the procedure below. The recipe builds and deploys it as `dnsid-gse-<8 hex digits>-origin`, a new service.
- **An API already deployed on Cloud Run, to be protected where it is:** the recipe doesn't front an existing service,
  and nothing below makes it. The existing service stays reachable at its own `run.app` URL and through every route it
  has today, around the verifier, until its ingress is set to internal and Cloud Load Balancing and its default URL is
  disabled; that changes a resource the recipe didn't create, which guardrails 3 and 9 leave to the user. **Stop
  here** and tell the user. Their choices: rebuild it from its source as a separate service (the procedure below; the
  existing service is untouched and unprotected until they close or retire it themselves), or a design of their own,
  which must settle the decisions at the end of this page.
- **An existing load balancer, or an API not on Cloud Run:** not supported; the decisions at the end of this page.

Two more things to settle first:

- **Real data.** `MODE=live` opens the API's own `run.app` URL to every caller for the `deny-forged-identity` case.
  Run the full suite only against an isolated deployment whose API serves synthetic data. For an API with real data,
  stop before `MODE=live` and agree on a separate validation design with the user; report `deny-forged-identity`
  (ADD-04) and the cases not run as **not run**, never as passed. `MODE=allow` changes nothing and may run.
- **A second deployment in the same project.** The default `STATE_DIR` is one per project, so the adapted copy would
  find the sample's deployment there: `scripts/deploy.sh` and `scripts/teardown.sh` refuse state that another copy of
  the recipe made. Give the adapted copy its own, the same for its deploy, live tests and teardown:
  `STATE_DIR=~/.local/state/dnsid-gcp-service-extensions/<project>-<api>` (outside the recipe directory).

## The procedure (the API's source, a new service)

First make the adapted copy: copy the recipe directory to a folder of its own (`cp -R <clone>/recipes/34-gcp-service-extensions
<new folder>`, outside the clone) and make every change below there, so the sample stays as it was. Paths are in the
recipe; line numbers are approximate. Make the changes in this order; step 11 runs the tests.

1. **Make the API check the verifier's attestation.** Accept `x-dnsid-verified-domain` and `x-dnsid-governance-id`
   only with exactly one valid `x-dnsid-attestation`; never trust the headers' presence. The contract is
   `checkAttestation` in `demo-bank/server.ts` (made by `attest` in `src/attestation.ts`): the value is
   `v1.<unix seconds>.<base64url MAC>`, the MAC is HMAC-SHA256 over
   `"dnsid-attestation v1\n<seconds>\n<domain>\n<governance>"`, compared in constant time, at most 30 s old and at
   most 5 s ahead. The key is `DNSID_ATTESTATION_KEY` (32 to 256 characters from `A-Z a-z 0-9 - _`, used as ASCII
   bytes), passed to the service as an environment variable. Google's load balancer can forward requests without the
   authorization policy for some minutes after it is created, so this check is what refuses them. The API keeps its
   own authorization, as Demo Bank does.
2. **Answer as the tests expect, or change what checks it.** The image build's smoke test
   (`scripts/container-smoke.sh`) expects: listening on `PORT` (default 8080) and logging
   `"event":"origin_listening","port":<port>`; exit 0 on SIGTERM within 10 s with an `origin_stopped` record; without
   `DNSID_ATTESTATION_KEY`, exit 1 with one `origin_startup_failed` line naming the setting. The live cases expect, on
   the protected path: `cache-control: no-store` on every answer (`bankJson`, `scripts/live/cases.ts`);
   `HEAD` 200 with an empty body (`allow-trusted`); the same answer with a query string as without one
   (the fidelity cases add queries); and a JSON `{"error": "<code>"}` body with 403, 404 or 405 for its own refusals,
   unknown paths among them (`isBankAnswer`). They count requests by one JSON line per request on
   stdout with `"event":"origin_request"` (as `demo-bank/server.ts` writes).
3. **Give it its runtime settings.** `google_cloud_run_v2_service.origin` in `infra/service/main.tf` gives the API one environment variable, `DNSID_ATTESTATION_KEY`; a service account
   (`google_service_account.origin`) with no roles; port 8080; 1 CPU and 256Mi, CPU only during requests; a 10 s
   request timeout; 80 concurrent requests; one to `origin_max_instances` instances. If the API needs more (other
   settings, secrets from Secret Manager with a role on its service account, a database or a VPC, more memory or a
   longer start), add it there, and change the assertion in `infra/service/tests/service.tftest.hcl`
   that Demo Bank gets `DNSID_ATTESTATION_KEY` and nothing else to name what the API gets. Never put a secret's value
   in the Terraform files. `tsconfig.json` type-checks `demo-bank/`: add the API's directory if it is TypeScript.
4. **Build the image.** In `cloudbuild.yaml`, step `build-origin` builds `demo-bank/` as
   `${_ORIGIN_IMAGE}`: build the API's own directory. In `scripts/lib/build-context.sh`, `BUILD_CONTEXT_FILES` lists
   Demo Bank's files: list the API's instead. Keep the image name `origin`: `scripts/deploy.sh` tags it
   `<repository>/origin:<tag>`, and the `origin_image` validation in `infra/service/variables.tf`
   requires an Artifact Registry image named `origin`, by digest. Changing the name means changing that pattern, what
   `deploy.sh` passes, and `infra/service/tests/service.tftest.hcl`. Tests to follow:
   `tests/unit/build-config.test.ts` (the build step, the image's files and the upload allowlist).
5. **Change the container checks.** In `scripts/container-smoke.sh`, `check_image origin` requires the entry point
   `["node","server.ts"]` (no CMD, user 1000:1000, linux/amd64, `node` in the image) and the next lines require `/app`
   to hold only `LICENSE`, `package.json`, `server.ts`: check the API's image. `origin()` in `tests/container/probe.ts`
   expects Demo Bank's answers, each `cache-control: no-store`: `GET`/`HEAD /accounts` 200 with
   `"synthetic": true`; 403 `{"error":"identity_context_required"}`, `…_context_invalid`,
   `identity_attestation_required`, `identity_attestation_invalid`; `POST` 405; `/other` 404. Write the API's answers
   to the same requests, keeping a refusal for each missing, duplicated or forged attestation. `tests/unit/build-config.test.ts`
   checks the smoke script's build mode.
6. **Probe it on loopback.** The probe runs in the image build, but also against the API on this machine, before
   anything is billed: start the API with `PORT=18080` and `DNSID_ATTESTATION_KEY=<any 32 to 256 allowed characters>`
   (Demo Bank, from the recipe directory: `PORT=18080 DNSID_ATTESTATION_KEY=<key> node demo-bank/server.ts`), then, from the recipe directory, `DNSID_ATTESTATION_KEY=<the same> node tests/container/probe.ts origin 18080`. It
   prints one JSON line with a `"pass"` per case and exits 0 when all pass (Demo Bank: 8 of 8). Stop the API after.
7. **Set the protected path.** `PROTECTED_PATH` in `scripts/lib/deploy-out.ts` is `/accounts`, the path the
   readiness and live tests request (and the base of `bypass_routes.http` and `dotdot_path`). Make it a GET path of
   the API. `scripts/deploy.sh` writes `/accounts` separately in its readiness step (the `Waiting for unsigned GETs`
   message and the `deploy-tool.ts ready` call) and in the `Endpoint:` summary line: use the same path. Tests to follow: `tests/unit/deploy.test.ts`, `tests/unit/deploy-tool.test.ts`.
8. **Recognize the API's answer at readiness.** `isOriginAnswer` in `scripts/lib/deploy-tool.ts`
   tells a request that bypassed the policy by Demo Bank's answer (no-store JSON with an `error`, or
   `"bank": "Demo Bank"`). Make it recognize the API's answer to an unsigned request; otherwise a bypass reads as "not
   ready" and the 600 s hold (`ready_after_bypass_s`) is not applied. Tests to follow: `tests/unit/deploy-tool.test.ts`.
9. **Change the live assertions** in `scripts/live/cases.ts`:
   - `isBankData` and `isBankAnswer`: success is Demo Bank's JSON (`"bank": "Demo Bank"`,
     `"synthetic": true`), its refusals JSON `error` bodies with 403, 404 or 405 (not the verifier's). Recognize the
     API's success and refusals.
   - `servedToAgent`: Demo Bank echoes the identity it accepted as `caller.verifiedDomain` and
     `caller.governanceId`; the allow cases require the signer's, under a trusted ID. Have the API echo the same, or
     replace this with another proof that the verified identity reached it.
   - `app-account-policy`: Demo Bank's mapping (`accountsFor`, imported from `demo-bank/server.ts`),
     `/accounts/<id>` and 403 `{"error":"account_not_permitted"}`. Use the API's own rule: one request it allows and
     one it refuses for this agent.
   - `fidelity-escaped-path`: `/%61ccounts`, signed as `/accounts`. Use the escaped and plain forms
     of the API's path.
   - `deny-forged-identity`: expects 403 `identity_attestation_required` and
     `identity_attestation_invalid` from the API's own URL (synthetic data only: see "Real data" above).

   `scripts/live/request.ts` (what `scripts/sign-request.sh` runs) judges and prints Demo Bank's answer and accounts:
   it follows `isBankData`; adjust its printed lines. Tests to follow: `tests/unit/live.test.ts` and
   `tests/unit/request.test.ts`, with `tests/support/live-edge.ts` (a simulated edge serving Demo Bank's answers).
   To try the API's own paths by hand before changing anything here, `scripts/sign-request.sh GET <https URL>` (or
   `HEAD`) requires the origin recorded in `DEPLOY_OUT` by default. See [signing](signing.md) for other origins.
10. **Keep the origin-log evidence working.** `originRequests` in `scripts/live/cloud.ts` proves a refused request
    never invoked the API by counting Cloud Logging entries with `jsonPayload.event="origin_request"` from the Cloud
    Run service in `origin_service`, once a control request has appeared (`scripts/live/test-live.ts`). The control
    is found by `servedRequestTimes` in the same file: the entries with `jsonPayload.outcome="served"` and
    `jsonPayload.verifiedDomain="<the agent>"`, which also measure this machine's clock against the log's. Keep
    step 2's log line with those two fields on a served request, or change both filters to match the API's own
    request log. Tests to follow: `tests/unit/live.test.ts`.
11. **Keep the closure, then test.** Leave the `origin` service's ingress internal-and-load-balancing and its default
    URL disabled (`infra/service/main.tf`). Run `scripts/test-local.sh`. `tests/unit/origin.test.ts`,
    `tests/unit/local-path.test.ts` and `SKILL.md` step 3's local mode run Demo Bank itself from `demo-bank/`: they
    keep passing while it stays in the tree, and say nothing about the API; no local test exercises the API itself
    but step 6's probe. Then deploy with the copy's own `STATE_DIR` and test live (`SKILL.md` steps 6 and 7).

## An existing service or load balancer, or an API not on Cloud Run: decisions to make

The recipe doesn't support these (`SKILL.md`, Scope). The starting point is the parts of `infra/service/main.tf` that
don't build the load balancer or Demo Bank: `random_password.attestation_key`, the verifier's service account and
`google_cloud_run_v2_service.verifier`, its serverless NEG and HTTP/2 backend service
(`google_compute_region_network_endpoint_group.verifier`, `google_compute_backend_service.verifier`),
`google_network_services_authz_extension.dnsid` (`fail_open = false`) and `google_network_security_authz_policy.dnsid`.
The API needs step 1's check. Settle these with the user before writing code:

- **How the existing service's other routes are closed.** Its `run.app` URL and any other load balancer or domain
  mapping in front of it reach it without the verifier. Who changes its ingress and default URL, and when (guardrails
  3 and 9: not you, without the user).
- **Which forwarding rules the policy targets.** Its `target.resources` must list every rule in front of the API.
  `checkCoverage` (`scripts/lib/inventory.ts`) passes only if every rule whose URL map reaches the API is a target of
  a CUSTOM policy naming the extension with no HTTP rules, and no other rule uses the deployment's address.
- **What else shares those rules.** With no `http_rules` the policy applies to every request on a rule, so other
  services behind it would need signed requests too. A policy with HTTP rules isn't counted by `checkCoverage`.
- **How other routes to the API are closed.** `checkNoRewrite` requires the URL map to route only to the API's
  backend, with no rewrites, redirects or route actions; `checkNoCdn` requires Cloud CDN off on every backend that
  reaches it; `deny-bypass-http` expects nothing on plain HTTP (the recipe has no port-80 rule).
- **How the API's own URL is kept closed.** On Cloud Run: ingress `INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER` and
  `default_uri_disabled = true`. Elsewhere, decide what replaces them. `originReach` counts only NEGs ("instance
  groups can't reach a Cloud Run service"), so the reach analysis must be redone for other backends.
- **How the attestation key reaches the API.** Today Terraform's service stage generates it, gives it to the verifier
  and Demo Bank as `DNSID_ATTESTATION_KEY`, never outputs it, and keeps it in the private state. Decide where it is
  made and stored and how both services get it outside that stage.
- **How the live tests find the routes.** `deploy-tool.ts` builds `bypass_routes` (`http`, `origin_run_app`,
  `verifier_run_app`, `dotdot_path`) from the stage's outputs; `refs` in `cases.ts` reads `forwarding_rule`,
  `url_map`, `origin_backend_service`, `origin_neg`, `origin_service`, `authz_extension`. Decide what each names.
- **How the forged-identity case reaches the API.** `deny-forged-identity` opens and closes Demo Bank's `run.app`
  URL through `setOriginExposure` in `cloud.ts` (Cloud Run only). Decide how to show the API refuses forged headers
  without the verifier, or report the case as not run.
- **Where the API's logs come from** for the `origin_request` evidence: `originRequests` reads
  `resource.type="cloud_run_revision"`.
- **Which certificate readiness and the live tests pin.** They pin the deployment's self-signed certificate; an
  existing load balancer serves its own.
- **Which authorities the verifier serves.** `DNSID_SERVED_AUTHORITIES` must list exactly the hosts the policy's
  forwarding rules answer for (an address, or the domain names an existing load balancer serves), and nothing else.
- **What teardown removes.** `scripts/teardown.sh` destroys only what the stages' state records and requires that
  nothing named after the deployment remains. Decide which resources the stage owns, so teardown never removes the
  existing load balancer or service (`SKILL.md`, guardrail 9).
