# The user's own API behind the middleware

The one case that works today: the user's API added as **routes in the recipe's new project**, beside Demo Bank,
so every request to it passes the middleware. Follow these steps in order, inside the recipe folder (SKILL.md, "Two
locations"), with SKILL.md's workflow: 1 with its step 1; 2 to 5 at its step 3, after step 2 (its steps 4 and 5 then
run `--check` and the tests, once each); 6 after its step 5; 7 at its step 6; 8 at its step 7.

The example is a list, one item and a route below the item: `GET /api/invoices`, `GET /api/invoices/<id>`
and `GET /api/invoices/<id>/payments`, with ids like `inv_` and ten lower-case letters or digits. Every command and
result below ran in a copy of the recipe (Node.js 24.22.3), in bash and in zsh; nothing here ran on Vercel.

Anything in the right-hand column of SKILL.md's scope table is design work before any code; for an **existing Vercel
project**, start from what would have to be copied: `middleware.js`, `src/`, the pinned `@dnsid-ai/*` packages and
`overrides`, `@vercel/functions`, `engines.node` `24.x` and `"type": "module"`.

## 1. Ask the user

- The API's source (the files), and its routes: each path, the methods it serves, and for each id in a path its exact
  format (characters, length, a fixed prefix).
- Only GET and HEAD without a body are built. Any other method (a POST, with or without a body) gets the middleware's
  403 `REQUEST_UNSUPPORTED`, signed or not (run locally). For such a route, offer: leave it out for now, serve it
  outside this project, or design `Content-Digest` coverage (SKILL.md scope). The GET routes may go ahead without it.
- Its handler style (step 4 converts the common ones).
- Its npm dependencies, and whether any needs an install script.
- Its environment variables (both checks name, with a `WARNING`, each one the uploaded code reads), and whether it
  needs a custom domain.
- Whether it already runs on Vercel (then it stays reachable there without the gate until they retire it).
- Which organizations may call each route (one trust list for all routes is the reference; per route, step 9). It is
  required: with routes of the user's own in `src/routes.mjs`, `deploy.sh` has no default trust list and stops before
  anything is made unless `DNSID_TRUSTED_GOVERNANCE` is set (so does `deploy.sh --update` of a deployment made with
  the default).
- What a verified agent may see (`X-DNSid-Verified-Domain` is its domain), as Demo Bank limits an agent to its own
  account. Say plainly: trusting the sandbox organization (`dnsid-sandbox.io`) lets every sandbox agent read
  everything the routes serve, unless the handler limits it by that domain.
- Whether any route must stay open to anyone, such as a health check. This recipe can't leave a route unverified
  (SKILL.md, guardrail 3): offer to serve it outside this project, or to keep it verified so its callers sign as
  trusted agents. Left out of `src/routes.mjs`, it answers the middleware's 403 `ROUTE_NOT_ALLOWED`.

Stop and design if it needs a custom domain or an install script (step 9). For an environment variable (an API key):
this recipe sets none of the API's own and supports no secret; offer the routes that need none now.

## 2. Write each route's pattern

One entry per route in `src/routes.mjs`, a name and exactly one spelling, never `.*` or `[^/]+`:

```js
{ name: "invoices", pattern: /^\/api\/invoices$/ },
{ name: "invoice", pattern: /^\/api\/invoices\/inv_[a-z0-9]{10}$/ },
{ name: "payments", pattern: /^\/api\/invoices\/inv_[a-z0-9]{10}\/payments$/ }
```

The id's format comes from the user. The middleware compares the path byte for byte after URL parsing, and **the
pattern you write is the rule** (the comment atop `src/routes.mjs` enforces nothing).

**Characters an id may use:** letters (either case), digits, `-` and `_`. Tested locally: `new URL` keeps each of them
exactly as sent, and with the pattern above every other spelling of step 5's list was refused by the middleware
through `serve-local.mjs` (step 6). On Vercel only Demo Bank's ids (`acct-` and hex) have run live, so an id with `_` or
upper case is tested there only when step 8 runs. For each class a pattern allows, step 5 tests these extra spellings:

| The id allows | Extra spellings to test |
|---|---|
| any character | it percent-encoded, in both cases where it has letters: `_` as `%5f` and `%5F`, `-` as `%2d` and `%2D`, a letter as its code (`i` as `%69`) |
| letters of one case | the other case (`INV_…`, `inv_012345678A`) |
| a length or prefix | one shorter, one longer, and a character outside the class in its place (`inv-…` for `inv_…`) |
| a length range | both ends served (the shortest and the longest id, step 5's first test), and one shorter than the minimum and one longer than the maximum refused; with a minimum of 1, one shorter is the empty id, `/api/<route>/` |

**A query** (`?status=open`) isn't matched: the handler gets it as sent, and the signature covers it (`@target-uri`;
live, `deny-tampered` refused a query changed after signing). Check 2 sends one; a unit test (step 5) shows the filter.

**Any other character: stop and design.** URL parsing changes `\` (to `/`), `"`, `<`, `>`, `^`, `` ` ``, `{` and `}`
(percent-encoded) and cuts the path at `?` and `#`, so a pattern never sees them as sent; `.` makes dot segments and
file extensions; `%` makes escapes something after the middleware may decode; `/` splits segments; and `~ ! $ & ' ( )
* + , ; = : @ |` are delimiters, or decoded, in some layers (`+` as a space by form decoders). The design must settle:
the one spelling of each id that is accepted; that the handler reads the id as sent, or decodes it exactly as the
matcher compared it; which other spellings are refused, with a unit test and a live check for each; and whether the
API's own lookup treats two spellings as the same id.

## 3. Put the code where it is uploaded

- **Handlers in `api/`**, one file per route that only imports and exports, as `api/accounts.js` and
  `api/accounts/[id].js` do. For an id, Vercel's dynamic segment: `api/invoices.js` and `api/invoices/[id].js`. The
  name in brackets is free (`[symbol].js` works as well): the code reads the id from the path, never by that name.

  ```js
  import { invoices } from "../src/invoices.mjs";   // "../../src/…" in api/invoices/[id].js
  export default { fetch: invoices };
  ```

- **A route below an id:** a folder named like the id's file, `api/invoices/[id]/payments.js`, beside
  `api/invoices/[id].js`, importing `"../../../src/invoices.mjs"` (one `../` per folder). The recipe has no such route:
  `serve-local.mjs` (step 6) finds its file by its reading of Vercel's file routing (an exact name, else a `[segment]`
  file or folder), but how Vercel serves it is unproven until step 8.

- **Everything else as files directly in `src/`** (the user's code too, such as `src/invoices-api.mjs`), each with
  a name of its own: files from different folders that share a name (`route.js`) are renamed, and their imports of
  each other changed to `./<new name>`. A subfolder of `src/` fails ADD-11 in `tests/unit/bank.test.mjs`, which reads
  every entry of `src/` as a file (`EISDIR`); that test isn't edited (guardrail 4). Code anywhere else, such as `lib/`,
  passes every unit test but isn't uploaded (`.vercelignore`); `--check` (SKILL.md step 4) catches it.

## 4. Give the API the recipe's handler form

The recipe's handlers are `export default { fetch }`, a function taking a Web `Request` and returning a `Response`.
The middleware lets **HEAD** through as well as GET. Write one function in `src/` that re-checks what the middleware
set, calls the user's code unchanged through a table with one entry per route name of step 2, asks it with GET for a
HEAD request and returns that answer's status and headers with no body (a handler that branches on the method would
answer HEAD with 405), and adds a header of the API's own, so an answer from the API can be told from the
middleware's or Vercel's:

```js
// src/invoices.mjs
import { rawPath, routeOf } from "./routes.mjs";
import { getInvoice, listInvoices, listPayments } from "./invoices-api.mjs";   // the user's code, unchanged

// One entry per route name of src/routes.mjs, each called (request, id), id being path.split("/")[3] as
// demo-bank/bank.mjs reads it; an entry whose code takes only a Request drops id, as `invoices` does.
const HANDLERS = {
  invoices: request => listInvoices(request),
  invoice: (request, id) => getInvoice(request, id),
  payments: (request, id) => listPayments(request, id)
};

export async function invoices(request) {
  const path = rawPath(request.url);
  const route = routeOf(path);
  if (!request.headers.get("x-dnsid-verified-domain") || !Object.hasOwn(HANDLERS, route) || route !== request.headers.get("x-dnsid-route")) {
    return Response.json({ denied_by: "invoices", reason: "ROUTE_MISMATCH" }, { status: 403, headers: { "Cache-Control": "private, no-store", "X-Invoices": "1" } });
  }
  const asked = request.method === "HEAD" ? new Request(request, { method: "GET" }) : request;
  const answer = await HANDLERS[route](asked, path.split("/")[3]);
  const headers = new Headers(answer.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Invoices", "1");
  return new Response(request.method === "HEAD" ? null : answer.body, { status: answer.status, headers });
}
```

Only the imports and the table change with the style:

| The user's style | Imports, and the table |
|---|---|
| Plain exported functions taking a Web `Request` (above) | as above |
| A default export function per route, each in its own file | read each handler first: it must take a Web `Request` and return a `Response` (if it takes `(req, res)`, it is the next row). Then `import listInvoices from "./invoices-handler.mjs";` and so on, one unique file name each; the table as above |
| Node style `(req, res)`, Express or another framework | not in the reference: design the rewrite to a Web `Request` and `Response` with the user |

**Method-named exports, one file per route** (`export async function GET(request, …)` in each, as in
`invoices/route.js`, `invoices/[id]/route.js` and `invoices/[id]/payments/route.js`): copy each file into `src/` under
a name of its own, then import each `GET` under an alias:

```js
import { GET as listInvoices } from "./invoices-route.mjs";            // was invoices/route.js
import { GET as getInvoice } from "./invoice-route.mjs";               // was invoices/[id]/route.js
import { GET as listPayments } from "./invoice-payments-route.mjs";    // was invoices/[id]/payments/route.js

const HANDLERS = {
  invoices: request => listInvoices(request),
  invoice: (request, id) => getInvoice(request, { params: { id } }),
  payments: (request, id) => listPayments(request, { params: { id } })
};
```

A `GET` gets the id as it already reads it: here `{ params }`, as Next.js route handlers take it (a plain object also
works with `await params`); one reading `request.url` needs only `request`. Each style passed every unit test and the
signed requests of step 6.

Limit what a verified agent may see as agreed in step 1. Then add the API's npm dependencies, with the user's
approval: `npm install --save-exact <name>@<version>` for each updates `package.json` and `package-lock.json` together
(keep both: Vercel installs from the lockfile); then `npm audit --omit=dev`. `.npmrc` sets `ignore-scripts=true`, so a
dependency that needs an install script doesn't work (step 9).

## 5. Unit tests

`tests/unit/invoices.test.mjs`, three tests, run with the reference's at SKILL.md step 5 (`npm test`: all must pass;
the count is the `ℹ pass` line):

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { routeOf } from "../../src/routes.mjs";
import { invoices } from "../../src/invoices.mjs";

const ID = "inv_0123456789";
const call = (path, headers = {}, method = "GET") => invoices(new Request(`https://orders.example.com${path}`, { method, headers }));
const verified = route => ({ "x-dnsid-verified-domain": "agent.partner.example", "x-dnsid-route": route });

test("each route is served when verified for it, HEAD without a body", async () => {
  assert.equal((await call("/api/invoices", verified("invoices"))).status, 200);
  assert.equal((await call(`/api/invoices/${ID}`, verified("invoice"))).headers.get("x-invoices"), "1");
  assert.equal((await call(`/api/invoices/${ID}/payments`, verified("payments"))).status, 200);
  const head = await call(`/api/invoices/${ID}`, verified("invoice"), "HEAD");
  assert.deepEqual([head.status, await head.text()], [200, ""]);
});

test("refused for another route's verification or with none", async () => {
  for (const [path, headers] of [["/api/invoices", verified("invoice")], [`/api/invoices/${ID}`, verified("accounts")],
    [`/api/invoices/${ID}/payments`, verified("invoice")], ["/api/accounts", verified("accounts")], ["/api/invoices", {}]]) {
    assert.equal((await call(path, headers)).status, 403);
  }
});

test("every other spelling matches no route", () => {
  assert.equal(routeOf("/api/invoices"), "invoices");
  assert.equal(routeOf(`/api/invoices/${ID}`), "invoice");
  assert.equal(routeOf(`/api/invoices/${ID}/payments`), "payments");
  for (const path of [/* the spellings of the table below */]) assert.equal(routeOf(path), null, path);
});
```

The other spellings, the same list in the unit test, the local checks (step 6) and the live checks (step 8):

| Route | Other spellings |
|---|---|
| `/api/invoices` | `/API/invoices`, `/api/Invoices`, `/api/%69nvoices`, `/api//invoices`, `/api/invoices/`, `/api/./invoices`, `/api/x/../invoices`, `/api/invoices%2f`, `/api/invoices.js`, `/api/invoices;x`, `/api/invoices%00` |
| `/api/invoices/<id>` | `/api/invoices/inv_0123456789/`, `/api/invoices//inv_0123456789`, `/api/invoices/./inv_0123456789`, `/api/invoices/x/../inv_0123456789`, `/api/invoices/inv_0123456789.js`, `/api/invoices/inv_0123456789;x`, `/api/invoices/inv_0123456789%00`, and the id's own (step 2): `inv%5f0123456789`, `inv%5F0123456789`, `%69nv_0123456789`, `INV_0123456789`, `inv_012345678A`, `inv_012345678` (too short), `inv_01234567890` (too long), `inv-0123456789` |
| `/api/invoices/<id>/payments` | `/api/invoices/inv_0123456789/payments/`, `/api/invoices/inv_0123456789//payments`, `/api/invoices/inv_0123456789/./payments`, `/api/invoices/inv_0123456789/x/../payments`, `/api/invoices/inv_0123456789/Payments`, `/api/invoices/inv_0123456789/%70ayments`, `/api/invoices/inv_0123456789%2fpayments`, `/api/invoices/inv_0123456789/payments.js`, `/api/invoices/inv_0123456789/payments;x`, `/api/invoices/inv_0123456789/payments%00`, and each of the id's own spellings of the row above followed by `/payments` |

## 6. Run it behind the middleware on this machine

`scripts/serve-local.mjs` (copied in at SKILL.md step 2) serves the recipe's middleware and the project's handlers
over HTTPS on `localhost`, from a copy of only what `.vercelignore` uploads. DNSid is a stand-in: a throwaway agent
made at start, under the first governance ID of the trust list, ACTIVE. A local ALLOW proves the routes, the
signature check and the handlers without variables of their own (it removes each one its `WARNING` names, as a
deployment won't set them); not a real identity, and not Vercel's own handling of a path.

SKILL.md step 4 has run `--check`. Then check that every package the uploaded code imports is installed without the
dev tree (imports in single or double quotes). It starts with the Node range check of [node.md](node.md), so it stops
instead of running under another Node; with a Node outside `PATH`, put `export PATH="<bin folder>:$PATH";` before it,
and before the `nohup` start below (node.md):

```sh
node -e 'const [a,b,c]=process.versions.node.split(".").map(Number); if (!(a===24&&b*1000+c>=22001)) { console.error(`Node.js ${process.version} is active, not 24.22.1 or a later 24.x: put a passing bin folder first on PATH`); process.exit(1); }' &&
for m in $(grep -rhoE "(from|import) ['\"][^.'\"][^'\"]*['\"]" middleware.js api src demo-bank | sed -E "s/^(from|import) ['\"]//; s/['\"]$//" | grep -v '^node:' | sed -E 's#^(@[^/]+/[^/]+|[^@/][^/]*).*#\1#' | sort -u); do
  npm ls --omit=dev "$m" >/dev/null && echo "dependency: $m" || echo "NOT a dependency: $m"
done
```

Its log, its process id and the checks below go in a folder outside the recipe, `${TMPDIR:-/tmp}/own-api`, so nothing
is left in the recipe folder; remove it after step 8. Start the server in the background; its log has the address, its
certificate and the throwaway agent's key file. Port 8443 is the default; if the log says the port is in use, start it
again with `--port <another>` and use that port in `H` below.

```sh
mkdir -p "${TMPDIR:-/tmp}/own-api"
DNSID_TRUSTED_GOVERNANCE='<governance IDs>' <optional settings> nohup node scripts/serve-local.mjs --port 8443 > "${TMPDIR:-/tmp}/own-api/serve-local.log" 2>&1 & echo $! > "${TMPDIR:-/tmp}/own-api/serve-local.pid"
sleep 3; cat "${TMPDIR:-/tmp}/own-api/serve-local.log"
```

Save the checks as `${TMPDIR:-/tmp}/own-api/checks.sh`, with this example's paths replaced by the user's routes and the
spellings of step 5:

```sh
I=inv_0123456789
args=()
# Only set LOCAL_ORIGIN to the exact address printed by the local server.
if [ -n "${LOCAL_ORIGIN:-}" ]; then args=(--confirm-origin "$LOCAL_ORIGIN"); fi
# 1. unsigned: the middleware's 403 SIGNATURE_INVALID
for p in /api/invoices /api/invoices/$I /api/invoices/$I/payments; do
  echo "== $p"; curl -sSi --path-as-is "$H$p" | grep -iE '^(HTTP/|x-dnsid-decision:|x-invoices:|location:)|"reason"'
done
# 2. signed by a trusted agent: 200 from the API (its own header, no x-dnsid-decision), GET and HEAD
for p in /api/invoices /api/invoices/$I /api/invoices/$I/payments; do
  node scripts/sign-request.mjs "${args[@]}" --url "$H$p" --header x-invoices
  node scripts/sign-request.mjs "${args[@]}" --method HEAD --url "$H$p" --header x-invoices
done
node scripts/sign-request.mjs "${args[@]}" --url "$H/api/invoices?status=open" --header x-invoices   # a route with a query filter
# 3. every other spelling of step 5, unsigned, sent exactly as written
for p in /API/invoices /api/Invoices /api/%69nvoices /api//invoices /api/invoices/ /api/./invoices /api/x/../invoices \
         /api/invoices%2f /api/invoices.js '/api/invoices;x' /api/invoices%00 \
         /api/invoices/$I/ /api/invoices//$I /api/invoices/./$I /api/invoices/x/../$I /api/invoices/$I.js "/api/invoices/$I;x" /api/invoices/$I%00 \
         /api/invoices/$I/payments/ /api/invoices/$I//payments /api/invoices/$I/./payments /api/invoices/$I/x/../payments \
         /api/invoices/$I/Payments /api/invoices/$I/%70ayments /api/invoices/$I%2fpayments /api/invoices/$I/payments.js \
         "/api/invoices/$I/payments;x" /api/invoices/$I/payments%00; do
  echo "== $p"; curl -sSi --path-as-is "$H$p" | grep -iE '^(HTTP/|x-dnsid-decision:|x-invoices:|location:)|"reason"'
done
for id in inv%5f0123456789 inv%5F0123456789 %69nv_0123456789 INV_0123456789 inv_012345678A inv_012345678 inv_01234567890 inv-0123456789; do
  for p in /api/invoices/$id /api/invoices/$id/payments; do
    echo "== $p"; curl -sSi --path-as-is "$H$p" | grep -iE '^(HTTP/|x-dnsid-decision:|x-invoices:|location:)|"reason"'
  done
done
```

Run them from the recipe folder against the local server, with the values its log printed, then stop it:

```sh
LOCAL_ORIGIN=https://localhost:8443 H=https://localhost:8443 CURL_CA_BUNDLE=<its certificate> NODE_EXTRA_CA_CERTS=<its certificate> \
  DNSID_AGENT_ID=local-agent.serve-local.invalid DNSID_AGENT_KEY_FILE=<its key file> bash "${TMPDIR:-/tmp}/own-api/checks.sh"
kill "$(cat "${TMPDIR:-/tmp}/own-api/serve-local.pid")"
```

`--path-as-is` sends `/./` and `/x/../` as written, as `sign-request.mjs` does. Expected results:

| Check | Unit test (`routeOf`) | Local (`serve-local.mjs`) | Deployed (step 8) |
|---|---|---|---|
| 1. a route, unsigned | the route's name | middleware 403 `SIGNATURE_INVALID` | middleware 403 `SIGNATURE_INVALID` |
| 2. a route, signed, GET and HEAD | — | 200 from the API (`x-invoices: 1`; HEAD without a body), signed by the stand-in | 200 from the API, signed by the user's trusted agent |
| 3. `/./` and `/x/../` spellings | `null` | middleware 403 `SIGNATURE_INVALID`: URL parsing resolves them to the route before the middleware | recorded on Demo Bank's route: middleware 403 `SIGNATURE_INVALID` |
| 3. a `//` spelling | `null` | middleware 403 `ROUTE_NOT_ALLOWED` | recorded on Demo Bank's route: a 308 to the resolved path, then `SIGNATURE_INVALID` |
| 3. every other spelling | `null` | middleware 403 `ROUTE_NOT_ALLOWED` | a middleware 403 (`ROUTE_NOT_ALLOWED` or `SIGNATURE_INVALID`) or a platform 400 or 404, directly or after one redirect on the same host (send the `location` path the same way): never an answer from the API |

The local run gave exactly the local column for all 54 requests of this example: in bash and zsh before the query
check was added, then all 54 in bash only.

## 7. Deploy

SKILL.md step 6; its plan names the user's routes, public **beside Demo Bank's three** (`deploy.sh` and the live
tests need them); SKILL.md step 9 says what to tell the user.

## 8. Check the new routes live (approval gate)

The 23 live cases and their oracles request only Demo Bank's routes, and run as written (SKILL.md step 7). For the
new routes, with the user's approval for requests signed with their key (guardrail 7), run the same checks against
the deployment, with the user's trusted agent:

```sh
H="$(node -p 'require("./.deploy/deploy.json").endpoint')" DNSID_AGENT_ID=<agent> DNSID_AGENT_KEY_FILE=<its key file> bash "${TMPDIR:-/tmp}/own-api/checks.sh"
rm -r "${TMPDIR:-/tmp}/own-api"
```

Judge each answer by the deployed column of step 6; check 3 is judged as the live case `deny-bypass-path-variants`.
With a route trust list (step 9), also check 4: a trusted agent outside that list, with `sign-request.mjs` on the
route and on each spelling, is refused by the middleware: `GOVERNANCE_REJECTED` on the route, and on the spellings as
the live case `deny-bypass-restricted-signed` (`ROUTE_NOT_ALLOWED`, `GOVERNANCE_REJECTED` for a dot-segment spelling,
or a platform 400 or 404). Report these for the new routes only, never as live cases that passed.

## 9. Limits, and what changes with the reference's code

No path in the reference; stop and design if the API needs one:

- **Environment variables:** `infra/vercel.mjs` gives the new project only the middleware's settings
  ([configuration.md](configuration.md)), each as an `--env` of its deploy call; none of the API's own (step 1).
- **A domain:** the project has only its `*.vercel.app` address. The middleware verifies a request only when its `Host`
  is one the deployment serves: by default its own addresses, Vercel's `VERCEL_URL` and `VERCEL_PROJECT_PRODUCTION_URL`
  (`servedHosts` in `src/config.mjs`); any other `Host` is refused 403 `REQUEST_UNSUPPORTED` before verification, since
  a signature made for another host would otherwise verify. A custom domain needs `DNSID_ALLOWED_HOSTS` set to it and
  to every `*.vercel.app` address still used (it replaces the default). `serve-local.mjs` doesn't check the `Host`.
  Custom, wildcard and other generated domains are untested, locally and live.
- **Install scripts:** `.npmrc` sets `ignore-scripts=true` for every dependency.
- **Methods other than GET and HEAD:** refused `REQUEST_UNSUPPORTED` (step 1).
- **A route open to anyone:** the middleware runs on every path and refuses one not in `src/routes.mjs` with 403
  `ROUTE_NOT_ALLOWED` (run locally through `serve-local.mjs`; on Vercel, recorded only for other spellings of Demo
  Bank's routes). Opening one is a change to the middleware, which this skill doesn't make (step 1).

Code changes beyond adding routes; design them with the user, and the reference tests none of them:

- **A trust list per route:** there is no setting for it. `createAuthorizer` in `src/authorize.mjs` hard-codes it
  (`route === "internal" ? RESTRICTED_ENTITIES : config.trustedEntities`). The SDK's identity check uses
  `DNSID_TRUSTED_GOVERNANCE` for every route, so a route's list can only narrow it: each ID must also be in it.
  `serve-local.mjs`'s stand-in agent is under the first ID of the trust list only (with that ID's first pin, when
  pinned, so a local ALLOW doesn't test a pin).
- **Replacing or removing Demo Bank's routes:** everything built on them changes too: unit tests (16 of 79 failed,
  on an earlier version), the readiness probe and bypass paths in `infra/vercel.mjs`, `scripts/lib/oracles.mjs` and
  `scripts/test-live.mjs`. Keep ADD-11 and ADD-09 in `bank.test.mjs`: they aren't Demo Bank's.
