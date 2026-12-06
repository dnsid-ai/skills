# Security model and limitations

Tell the user every item below when reporting a result.

- **The API's attestation check is essential.** Unlike the Lambda@Edge recipe, a request is not always refused before
  it reaches the origin: while Google applies a new authorization policy, a request can reach the API without the
  verifier (below). Demo Bank's own check of the attestation is what keeps it from being served; **an API that replaces
  Demo Bank must make the same check** ([own-api.md](own-api.md), step 1).
- **What a 403 means.** Every verification denial is the verifier's 403 with a reason code and `Cache-Control:
  no-store`. When the verifier can't answer (an outage, or past the 3,000 ms callout timeout) the load balancer blocks
  the request with its own generic 500 (`fail_open = false`). A front end that applies the policy forwards neither to
  the API.
- **Whom it trusts.** The verifier won't start without a trusted-governance list. The deploy script's default,
  `dnsid-sandbox.io`, trusts every agent of the shared sandbox organization, not only the user's.
- **Identity headers count only with the verifier's attestation.** The verifier removes every caller-supplied
  `x-dnsid-*` header and sets `x-dnsid-verified-domain`, `x-dnsid-governance-id` and `x-dnsid-attestation` (an
  HMAC-SHA256 over the two values and the time, under a per-deployment key Terraform generates and gives to the
  verifier and the API only). The API accepts the identity only with a valid attestation at most 30 s old. Their
  presence alone authenticates nothing: on a live deployment (2026-11-14) one of Google's front ends forwarded a request
  to the API without evaluating the authorization policy, about 12 minutes after the policy was created. That window is
  an open risk; the attestation is what keeps it closed. The other routes to the API stay shut by ingress limited to
  internal and Cloud Load Balancing traffic, the disabled default `run.app` URLs, and the authorization policy on the
  only forwarding rule. The key is readable by anyone who can read the services' configuration in the project
(`run.services.get`), and by whoever can read the Terraform state in `STATE_DIR`; with it, anyone could make an
attestation.
- **DNSid identifies; the API authorizes.** A verified identity says who the agent is and which organization is
  accountable for it, not what it may do. The sample API decides that itself, as a real API would: each verified domain
  reads only its own synthetic accounts, and another agent's is refused (403 `account_not_permitted`).
- **Replay** of a captured request within the signature's 300-second window (or a tighter one from `--settings`) is
  accepted. Preventing it needs a nonce
  store keyed on the accepted signature parameters, which SDK 0.37.0 doesn't return.
- **Bodies.** An authorization extension sees headers only, so only GET and HEAD without content are allowed.
- **Checkpoints** of the DNSid log live in each verifier instance's memory: no protection against a log rollback across
  a restart.
- **DNSSEC.** The SDK's Node resolver reports DNSSEC as UNKNOWN, so the verifier runs in `auto` mode by default (and
  `validated` or `required` would refuse every request); never describe an allow as DNSSEC-validated.
- **Internal ingress** admits traffic from the project's own VPC; close that route in a project with other workloads.
- **Unauthenticated invocation.** Google requires a callout's Cloud Run service to allow unauthenticated invocation;
  the recipe disables the invoker check rather than granting `allUsers`, and relies on ingress and the disabled
  default URLs.
- **Self-signed certificate.** The quick start's endpoint uses a certificate issued for its IP address; clients pin it
  (it is in `deploy-out.json` with its SHA-256 fingerprint) rather than skipping verification. Production uses a managed
  certificate on a name. It is valid for seven days: deploy again from nothing to go on.
- **Revocation** takes effect without a redeploy or a configuration change. Its timing: one observation, never a
  guarantee and with no propagation bound, in `SKILL.md` (Evidence status).
- **Secrets.** Terraform state holds the certificate's private key; it stays in `STATE_DIR` (private, outside the
  repository). The local mode's agent keys stay where the `dnsid` CLI writes them. Nothing prints a key, a token or a
  signature value.
