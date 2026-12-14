#!/usr/bin/env node
// Serves the recipe's middleware and the project's handlers on this machine,
// over HTTPS, before anything is deployed. Run it in the recipe folder after
// `npm ci` (needs openssl):
//
//   DNSID_TRUSTED_GOVERNANCE='<governance IDs>' node scripts/serve-local.mjs [--port 8443] [--check]
//
// --port picks the port on 127.0.0.1 (default 8443; 0 takes a free one, and the
// address printed says which); a port in use stops it with a plain message.
// It copies only what .vercelignore uploads into a temporary folder and serves
// from there, so code a handler imports from outside the upload fails here as
// it would on Vercel; the settings (src/config.mjs) are validated as
// deployed, and printed as deploy.sh prints them (an unknown DNSID_ variable is
// refused), every handler under api/ is imported at start, and --check stops
// after that. Every request runs the middleware; an allowed one goes to its api/
// file the way Vercel's file routing picks it (an exact file, else a [segment]
// file or folder). A variable the uploaded code reads that a deployment
// doesn't set is named and removed here too, so the handlers run without it.
//
// DNSid itself is a stand-in: the resolver knows one throwaway agent, with a
// key made at start, under the first governance ID of the trust list, ACTIVE
// and fresh, and with that organization's first pinned entity key thumbprint
// when DNSID_ENTITY_KEY_PINS pins it. With a DNSSEC mode other than auto it
// refuses as the deployed SDK does (its resolvers report UNKNOWN). So a local
// ALLOW proves the routes, the signature check and the handlers, not a real
// identity, a pin or Vercel's own handling of a path (its 308s and 404s); that
// is the live test's. Sends nothing anywhere; never prints the key.

import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { JWKS } from "@dnsid-ai/protocol";
import { HttpSignaturesProfile } from "@dnsid-ai/http-signatures";
import { LocalKeyProvider } from "@dnsid-ai/sdk/node";

const AGENT = "local-agent.serve-local.invalid";
const { values } = parseArgs({ options: { port: { type: "string", default: "8443" }, check: { type: "boolean", default: false } } });

const dir = mkdtempSync(path.join(tmpdir(), "serve-local-"));
const app = path.join(dir, "upload");
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));

// What .vercelignore uploads: its "!name" lines after "/*".
const uploaded = readFileSync(".vercelignore", "utf8").split("\n").filter(line => line.startsWith("!")).map(line => line.slice(1).trim());
for (const name of uploaded) if (existsSync(name)) cpSync(name, path.join(app, name), { recursive: true });
symlinkSync(path.resolve("node_modules"), path.join(app, "node_modules"), "dir");
// The effective settings as deploy.sh prints them, its warnings; a DNSID_ variable the recipe doesn't know is refused.
const { dnssecNotice, effectiveSettings, unsetVariables } = await import(pathToFileURL(path.resolve("infra/settings.mjs")).href);
const unset = unsetVariables(app);
for (const name of unset) delete process.env[name.split(" ")[0]];

const load = file => import(pathToFileURL(path.join(app, file)).href);
const handlers = readdirSync(path.join(app, "api"), { recursive: true }).filter(file => file.endsWith(".js")).map(file => path.join("api", file));
for (const file of handlers) {
  try {
    const handler = (await load(file)).default;
    if (typeof handler?.fetch !== "function") throw new Error("not the recipe's handler form, export default { fetch }");
  } catch (error) {
    console.error(`${file}: ${error.message}`);
    process.exit(1);
  }
}
const { configFromEnv, validateConfig } = await load("src/config.mjs");
let raw, config, settings;
try {
  settings = effectiveSettings(process.env);
  raw = configFromEnv(process.env);
  config = validateConfig(raw, { target: "vercel" });
} catch (error) {
  console.error(`serve-local: invalid configuration: ${error.message}`);
  process.exit(1);
}
console.log(`uploaded: ${uploaded.join(" ")}; handlers loaded: ${handlers.join(" ")}; configuration valid`);
console.log(settings.map(line => `  ${line}`).join("\n"));
if (dnssecNotice(process.env)) console.log(`WARNING: ${dnssecNotice(process.env)}`);
if (unset.length) console.log(`WARNING: the uploaded code reads ${unset.join(", ")}, which a deployment won't set: removed here too.`);
if (values.check) process.exit(0);

const { createAuthorizer } = await load("src/authorize.mjs");
const { createMiddleware } = await load("src/middleware.mjs");

// The throwaway agent and the stand-in resolver.
const keyFile = path.join(dir, "local-agent-key.json");
writeFileSync(keyFile, JSON.stringify({ ...generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" }), alg: "EdDSA" }), { mode: 0o600 });
const publicKey = await (await LocalKeyProvider.fromFile(keyFile)).signingKey();
const standIn = new HttpSignaturesProfile({
  domain: config.profileDomain,
  identityResolver: {
    async verifyDomain(domain) {
      if (domain !== AGENT) throw Object.assign(new Error(`stand-in knows only ${AGENT}`), { code: "RecordNotFound" });
      if (config.dnssecMode !== "auto") throw Object.assign(new Error(`DNSSEC ${config.dnssecMode}, state UNKNOWN (as deployed)`), { code: "DNSSECFailed" });
      return {
        domain,
        jwks: new JWKS([publicKey]),
        record: { governanceId: () => config.trustedEntities[0].governanceId },
        signingKeyThumbprint: config.trustedEntities[0].entityKeyThumbprints?.[0] ?? "stand-in-entity-key",
        verifyNonRevocation: async () => ({ loggedState: "ACTIVE", freshnessTime: new Date() })
      };
    }
  },
  httpMessageSignatures: { maxAge: config.signature.maxAgeSeconds, clockSkew: config.signature.clockSkewSeconds }
});
const middleware = createMiddleware({ config: raw, authorizerFactory: c => createAuthorizer(c, { signatureVerifier: standIn }) });

/** The api/ file Vercel's file routing would pick for a path, or null. */
function handlerFile(urlPath) {
  let at = app;
  const segments = urlPath.split("/").slice(1);
  for (const [i, segment] of segments.entries()) {
    const last = i === segments.length - 1;
    const entries = readdirSync(at);
    const dynamic = entries.find(name => /^\[[^\]]+\](\.js)?$/.test(name) && (last ? name.endsWith(".js") : !name.endsWith(".js")));
    const exact = last ? `${segment}.js` : segment;
    const next = entries.includes(exact) ? exact : dynamic;
    if (!next) return null;
    at = path.join(at, next);
  }
  return at.startsWith(path.join(app, "api")) && statSync(at).isFile() ? path.relative(app, at) : null;
}

async function serve(req, res) {
  const url = `https://${req.headers.host}${req.url}`;
  let response = await middleware(new Request(url, { method: req.method, headers: req.headers }));
  if (response.headers.get("x-middleware-next") === "1") {
    const headers = new Headers();
    for (const name of response.headers.get("x-middleware-override-headers").split(",")) {
      headers.set(name, response.headers.get(`x-middleware-request-${name}`));
    }
    const file = handlerFile(new URL(url).pathname);
    response = file
      ? await (await load(file)).default.fetch(new Request(url, { method: req.method, headers }))
      : new Response("no api/ file for this path\n", { status: 404 });
  }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-pkeyopt", "ec_param_enc:named_curve", "-nodes", "-days", "1",
  "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", path.join(dir, "tls-key.pem"), "-out", path.join(dir, "cert.pem")],
{ stdio: "ignore" });
const cert = path.join(dir, "cert.pem");
const server = https.createServer({ key: readFileSync(path.join(dir, "tls-key.pem")), cert: readFileSync(cert) }, (req, res) =>
  serve(req, res).catch(error => { console.error(`serve-local: ${error.message}`); res.writeHead(500).end(); }));
server.on("error", error => {
  console.error(error.code === "EADDRINUSE" ? `serve-local: port ${values.port} is in use; choose another with --port <n>` : `serve-local: ${error.message}`);
  process.exit(1);
});
server.listen(Number(values.port), "127.0.0.1", () => {
  const origin = `https://localhost:${server.address().port}`;
  console.log(`serving ${origin} (stand-in DNSid; trust list: ${config.trustedEntities.map(e => e.governanceId).join(",")})`);
  console.log(`unsigned:  curl -sSi --cacert ${cert} --path-as-is "${origin}/api/accounts"`);
  console.log(`signed:    NODE_EXTRA_CA_CERTS=${cert} DNSID_AGENT_ID=${AGENT} DNSID_AGENT_KEY_FILE=${keyFile} node scripts/sign-request.mjs --confirm-origin "${origin}" --url "${origin}/api/accounts"`);
});
