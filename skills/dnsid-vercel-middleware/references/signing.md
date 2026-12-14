# Signing requests as a DNSid agent

The client signs with RFC 9421 HTTP Message Signatures, as the SDK verifies them:

- covered components: `@method`, `@authority`, `@target-uri` (the SDK's required set without a body);
- `keyid` = `"<agent domain>#<kid>"` (the key file's key id), `alg` = `ed25519`, `created` = now,
  a fresh `nonce`, label `sig1`;
- exactly one signature: two `Signature` fields are refused `REQUEST_UNSUPPORTED`.

**`@authority` and `@target-uri` must be exactly what is sent**: the `<project>.vercel.app` host (or the user's
domain), the canonical path (`/api/accounts`, never `/api/accounts/` or an escape) and the query as sent. The middleware
rebuilds the URL from the `Host` header with the path and query as received. The live run allowed the same signed
query in each order it was signed in, over HTTP/1.1 and HTTP/2.

## With the skill's script

The signer checks the full HTTPS origin, including the effective port, before
opening the key. It reads `endpoint` from `DEPLOY_OUT` or
`${STATE_DIR:-.deploy}/deploy.json`. For a local fixture use the exact origin
printed by the server. For another API use `--confirm-origin https://api.example`
only after the user confirms that destination independently. Never derive that
option from an untrusted request URL. Credentials and fragments are refused.

`scripts/sign-request.mjs` signs with the recipe's own key-file signer (`scripts/lib/sign.mjs`, copied unchanged),
sends one GET or HEAD, and prints the status, `x-dnsid-decision`, `x-demo-bank`, `cache-control`, `content-type`,
`x-vercel-cache`, the origin only of a `location` (a login redirect's path and query carry a nonce; never a
`set-cookie`), any header named with `--header <name>` (repeatable; such as the API's own marker,
`references/own-api.md`) and, of a JSON answer, only its marker fields: `denied_by` and the reason code of a refusal,
or the `agent` the API answered (a HEAD has no body). No other body text, and never the query. So an API's own 503
shows only its status and headers: locally, see why in what the handler prints (the server's log, `serve-local.log`).

It sends the path exactly as given, as `curl --path-as-is` does (`/api/./orders` and `/api/x/../orders` arrive as
typed, not resolved to `/api/orders`), and signs the URL as URL parsing resolves it, as the recipe's live test signs
its path variants. For a canonical path the two are the same. Copy it into the recipe clone's `scripts/` and
run it there after `npm ci`:

```sh
DNSID_AGENT_ID=<agent domain> DNSID_AGENT_KEY_FILE=<private key file> \
  node scripts/sign-request.mjs --url "https://<project>.vercel.app/api/accounts"
```

It never prints the key, a signature or the signed headers, and it has no option that does. It refuses a method other
than GET or HEAD, a non-https URL, and missing `DNSID_AGENT_ID` or `DNSID_AGENT_KEY_FILE`, before signing (exit 2).
It exits 0 for any HTTP answer, a 403 included, and 1 only when signing or sending fails, with the reason (a refused
connection prints `ECONNREFUSED` and each address tried): read the printed status.

## In code

```js
import { keyFileSigner } from "./lib/sign.mjs";

const signer = await keyFileSigner(process.env.DNSID_AGENT_KEY_FILE);
const signed = await signer.sign(new Request(url, { method: "GET" }), { claimedDomain: process.env.DNSID_AGENT_ID });
const response = await fetch(signed, { redirect: "manual" });
```

`keySigner` signs as **any** claimed domain, with any `created`: that is what lets the live tests claim another
identity or send an expired signature. In the user's own client, claim only the key's own agent. The SDK's identity
manager (`createNodeIdentityManagerFromEnvironment`) refuses to sign as a revoked or mismatched identity; the recipe
doesn't use it because its negative tests need exactly those.

## Key handling

- The agent's key is a private JWK file; the Partner Preview Portal download works as-is with `DNSID_AGENT_KEY_FILE`.
  Keep it outside every Git repository, mode 600. Never read, print, copy or commit it.
- A signed request is a replayable credential for the deployment's signature window (300 s unless shortened): never echo signature headers or signed requests into
  the conversation, logs or tickets.
- If tool access to the key is blocked, ask the user; don't work around the block.
- A key file is a test arrangement; recommend managed key custody for production agents.

**Before signing, check the identity:** `node scripts/inspect-identity.mjs <agent domain>` must exit 0 (identity
verified and logged state ACTIVE), and its governance ID must be one the deployment trusts.
