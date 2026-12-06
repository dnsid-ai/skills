# Google Cloud: resources, constraints and the deployment

## Why a callout, not a plugin

Service Extensions plugins (Wasm) can't make outbound network calls, so they can't fetch DNS records, keys, status
documents or log evidence. DNSid verification therefore runs as a **callout**: an authorization extension that calls a
gRPC service (the verifier) on Cloud Run. Media CDN supports only plugins, so it is out of scope.

## What the recipe creates

`scripts/deploy.sh` applies two Terraform stages, each with its own state under `STATE_DIR`
(default `~/.local/state/dnsid-gcp-service-extensions/<project>`, never inside the repository):

- **`infra/bootstrap`**: enables the APIs it uses; the reserved global address the certificate is issued for; an
  Artifact Registry repository; the image build's own service account, its bucket (uploaded source and build logs) and
  three grants limited to that repository and bucket.
- **Cloud Build** (`cloudbuild.yaml`) builds the verifier and the sample API for linux/amd64, runs the container
  checks (`scripts/container-smoke.sh`) and only then publishes them; the next stage gets them by digest. The upload is
  an allowlist (`scripts/lib/build-context.sh`).
- **`infra/service`**: both Cloud Run services with runtime service accounts that hold no roles; serverless NEGs;
  backend services (the verifier's over HTTP/2; Cloud CDN off); a URL map with no rewrites, redirects or route actions;
  a self-signed certificate; the HTTPS proxy; one forwarding rule (443); the authorization extension
  (`fail_open = false`, 3,000 ms timeout, all request headers forwarded) and the `CUSTOM` authorization policy that
  targets the forwarding rule. Terraform also generates the attestation key and the certificate's private key; both
  are kept in this stage's state.

Every resource is named after a deployment name, `dnsid-gse-<8 hex digits>`, recorded in `STATE_DIR`, so a second
deployment in the same project doesn't collide and teardown removes only its own resources. A second deployment needs
its own `STATE_DIR` (the default is one per project); the scripts refuse state that another copy of the recipe made. Terraform pins Google
provider 8.11.0, TLS provider 4.4.2 and Random provider 3.9.1 (the attestation key; `infra/*/.terraform.lock.hcl`).

The deploy then records the project's load-balancing inventory (forwarding rules, proxies, URL maps, backend services,
authorization policies) for the live bypass checks, and waits up to 30 minutes until unsigned `GET /accounts` requests
over TLS pinned to the deployment's certificate, eight at a time on new connections, get the verifier's own
`403 signature_missing` on every probe for three minutes in a row; once Demo Bank itself has answered one (the
authorization policy not yet in force on some front end), for ten. Only then is `DEPLOY_OUT` confirmed.

## Login

The user's own Application Default Credentials (`gcloud auth application-default login`). Terraform reads them; the
scripts give gcloud a short-lived token minted from them, in a private temporary file
(`CLOUDSDK_AUTH_ACCESS_TOKEN_FILE`) removed on exit. Automation can supply `GOOGLE_OAUTH_ACCESS_TOKEN` (Terraform) and
`CLOUDSDK_AUTH_ACCESS_TOKEN_FILE` (gcloud) instead. Never a service account key, a `credentials` setting or
`gcloud auth activate-service-account`.

Permissions: enable APIs; create Compute Engine load-balancing, Network Services, Network Security, Cloud Run,
Artifact Registry, Cloud Storage and service account resources; grant roles on the deployment's own repository and
bucket; act as the build's service account; submit, read and cancel builds; read Cloud Logging (live tests). The
project Owner role covers all of it.

## Platform constraints to respect

- **Headers only.** An authorization extension sees request headers, never the body. That is why only GET and HEAD
  without content are allowed.
- **Fail closed is a 500.** With `fail_open = false`, a callout that errors or times out makes the load balancer return
  its own generic 500. The request is blocked; the code differs from the verifier's 403.
- **Timeouts.** Google's documents disagree on the allowed callout timeout range; the recipe uses 3,000 ms with a
  2,500 ms verification budget inside it. Confirm acceptance at the live test.
- **Header changes Google refuses.** A callout may not change `X-user-IP`, `CDN-Loop`, `X-Forwarded*`, `X-Google*`,
  `X-GFE*`, `X-Amz-*`, hop-by-hop headers, or (for authorization extensions) `:method`, `:authority`, `:scheme` and
  `host`. A response message over 128 kB closes the stream. The verifier only removes and sets `x-dnsid-*` headers.
- **What the load balancer does to requests.** It may lowercase header names, coalesces repeated headers, adds `Via`,
  `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Cloud-Trace-Context`, and redirects paths containing `/../`. Agents
  must not sign headers the load balancer adds. Byte-exact handling of the authority and target URI is checked by the
  live `fidelity-*` cases.
- **Cloud Run behind a callout** must allow unauthenticated invocation, and the load balancer presents no identity to
  the API. The recipe disables the invoker IAM check (rather than granting `allUsers`) and relies on ingress
  (internal and Cloud Load Balancing) and the disabled default `run.app` URLs.
- **Internal ingress admits the project's own VPC.** A project that runs other workloads must close that route.

## Changing trust

`DNSID_TRUSTED_GOVERNANCE` (comma-separated governance IDs) is a deploy input. Changing it is an update (approval
gate): `scripts/deploy.sh --update` with the new value and the deployment's own `STATE_DIR`, as SKILL.md step 6 says.
An update of the trust or the settings changes one resource, the verifier's Cloud Run service (a new revision). The
live tests change both Cloud Run services with `gcloud` and put them back, which leaves gcloud's name and version on
them; the service stage ignores those two fields, so an update after the live tests still changes only the verifier.

## Teardown

`scripts/teardown.sh`: cancels this deployment's queued or running builds and waits for them to stop; destroys the
service stage, then the bootstrap stage; lists every kind of resource the deployment creates by its name and requires
that none remains; only then removes the deployment's state (both stages' Terraform state, the build records, the
deployment record) and `deploy-out.json`. It works after a complete, interrupted or failed deployment; running it
twice is safe. Kept on purpose: the enabled APIs (the stage's state lists them, and the output names them as kept,
never as removed). Left in `STATE_DIR`, and named in the last lines of the output: `last-teardown.json` (the
teardown's record: the deployment's name and the project) and `live-out/` (the live tests' reports: the agent, the
endpoint address and the deployment's name); they are the user's to remove. Kept by Google Cloud as history: build
records, log entries, and deleted service accounts' 30-day undelete window.
