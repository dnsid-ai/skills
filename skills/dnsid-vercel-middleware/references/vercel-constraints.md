# Vercel constraints that shape this integration

Read from Vercel's documentation on 2026-11-17; live observations from the reference's deployments on 2026-11-17 and
2026-11-18, one each. Re-check a page (`https://vercel.com/docs/<path>.md`) before relying on a number.

## Routing Middleware

| Behaviour (documentation) | Consequence here |
|---|---|
| `middleware.js` at the project root is Routing Middleware; it runs "globally before the cache", and without a `matcher` on every request | No matcher: the middleware sees every request and decides (a matcher would be a second definition of "protected") |
| `config.runtime: "nodejs"` (the default); Vercel recommends migrating from the Edge runtime to Node.js | The unchanged SDK runs, with `node:dns`, `node:dgram` and HTTPS lookups (observed: SDK 0.37.0 on Node v24.22.3) |
| `next({ request: { headers } })` from `@vercel/functions/middleware` sends those headers "in place of the incoming request headers" | Allowed requests continue with the incoming headers minus any `X-DNSid-*` or `x-middleware-*` field, plus the three set by the middleware |
| Request limits: 14 KB URL, 4 MB body, 64 headers, 32 KB header | Not reached by GET/HEAD agent requests |
| Deployed to all regions regardless of function region settings; fewer regions on Hobby | Verification runs near the caller; each region's instances keep their own caches |
| A fault the middleware can't catch: 500 `MIDDLEWARE_INVOCATION_FAILED`; 504 `MIDDLEWARE_INVOCATION_TIMEOUT` (its page cites 25 s) | The 5,000 ms deadline answers a 403 `TIMEOUT` well before either limit; neither reaches the API |
| Next.js builds its own middleware (`proxy`) | Not supported as-is: the logic carries over, the entry point and tests don't |

## Fluid compute and caches

| Behaviour | Consequence here |
|---|---|
| Several invocations share one instance concurrently, with shared global state | The verifier stack is built once per instance and reused; records and keys stay cached in memory until their TTL; status and log evidence are fetched on every request |
| Runtime Cache is regional and ephemeral, kept across deployments, and on Hobby shared by every project of a team | Not used: it would only save cold lookups, and sharing across projects and deployments is the wrong scope for trust material |
| The CDN caches a function's response only with `s-maxage` or a CDN cache-control header | Demo Bank sends `private, no-store`; the middleware's 403 is `no-store`. Live: repeated unsigned requests after an allowed one were each refused, none cached |

## Node.js versions

New projects default to Node.js 26.x; the SDK 0.37.0 Node packages need `^22.23.4 || ^24.22.1 || >=26.12.1`. The
recipe pins `"engines": { "node": "24.x" }` (Vercel takes the latest 24 patch; v24.22.3 was observed).

## Platform layers before the middleware

| Layer | What the reference observed or documents |
|---|---|
| Firewall (DDoS mitigation, WAF IP blocking, custom rules, managed rulesets) | Runs first; a Deny is Vercel's 403 and never reaches the middleware |
| Bot protection and AI-bots rulesets | Off by default. In challenge mode they would stop signed agents before the middleware; a WAF rule can skip them for the protected routes. Not tested live |
| Deployment Protection | Covers the generated deployment URLs under Standard Protection. Live: the generated URL answered 302 to `https://vercel.com/` (the Vercel login), not 401. What it does to `deploy.sh`: `deployment.md`, "Before any change" |
| Path handling | Live: `//` in a path was answered by Vercel with 308 to the single-slash path; `%00` with a platform 400; `/api/internal/`, `;` and `%2f` reached the middleware (refused `ROUTE_NOT_ALLOWED`). Node's `Request` URL is WHATWG-parsed, so dot segments and backslashes arrive resolved |
| Plain HTTP | Live: a 308 to the same https URL |

## Not established

- An origin outside Vercel behind a rewrite: Vercel documents a secret header set on the rewrite that the origin
  checks; the reference has no such origin and tests none.
- The middleware's own time limit: 25 s on the error page, 300 s on the Fluid compute page. The 5 s deadline is under
  both.
