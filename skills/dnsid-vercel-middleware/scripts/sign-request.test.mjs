// The helper scripts, against a local HTTPS server that checks the signature
// with the SDK's real RFC 9421 verification (a stand-in resolver knows one
// agent; no network). Run in the recipe clone after `npm ci`, with the
// scripts copied into its scripts/ (needs openssl):
//   node --test scripts/sign-request.test.mjs
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { JWKS } from "@dnsid-ai/protocol";
import { HttpSignaturesProfile } from "@dnsid-ai/http-signatures";
import { LocalKeyProvider } from "@dnsid-ai/sdk/node";

const AGENT = "agent.partner.example.net";
const dir = mkdtempSync(path.join(tmpdir(), "sign-request-"));
const script = name => path.join(import.meta.dirname, name);
const keyFile = path.join(dir, "agent-private-key.json");
const { privateKey } = crypto.generateKeyPairSync("ed25519");
const jwk = privateKey.export({ format: "jwk" });
writeFileSync(keyFile, JSON.stringify({ ...jwk, alg: "EdDSA" }), { mode: 0o600 });
const publicKey = await (await LocalKeyProvider.fromFile(keyFile)).signingKey();

const verifier = new HttpSignaturesProfile({
  domain: "verifier.example.net",
  identityResolver: {
    async verifyDomain(domain) {
      if (domain !== AGENT) throw Object.assign(new Error(`no DNSid record for ${domain}`), { code: "RecordNotFound" });
      return { domain, jwks: new JWKS([publicKey]), record: { governanceId: () => "partner.example.net" } };
    }
  }
});

const seen = [];
let server;
let origin;

before(async () => {
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem")],
  { stdio: "ignore" });
  server = https.createServer({ key: readFileSync(path.join(dir, "key.pem")), cert: readFileSync(path.join(dir, "cert.pem")) }, async (req, res) => {
    seen.push({ ...req.headers, path: req.url });
    if (req.url === "/login-redirect") {
      return res.writeHead(302, { location: "https://login.example.com/sso-api?url=https%3A%2F%2Flocalhost&nonce=0123abcd", "set-cookie": "_vercel_sso_nonce=0123abcd", "content-type": "application/json" })
        .end('{"redirect":"https://login.example.com/sso-api?nonce=0123abcd"}');
    }
    if (req.url.startsWith("/echo")) return res.writeHead(req.url === "/echo" ? 200 : 403, { "content-type": "application/json" })
      .end(JSON.stringify({ agent: "s3cr3t-0123 x", denied_by: "dnsid-edge", reason: "token s3cr3t-0123", token: "s3cr3t-0123" }));
    if (req.url.startsWith("/login-page")) return res.writeHead(200, { "content-type": "text/html" }).end('<a href="/sso-api?nonce=0123abcd">log in</a>');
    const request = new Request(`https://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers });
    try {
      const identity = await verifier.verifySignedHttpRequest(request);
      if (req.url.startsWith("/api/internal")) throw new Error("restricted");
      res.writeHead(200, { "content-type": "application/json", "x-demo-bank": "1" }).end(JSON.stringify({ agent: identity.domain }));
    } catch (error) {
      const reason = error.message === "restricted" ? "GOVERNANCE_REJECTED" : "SIGNATURE_INVALID";
      res.writeHead(403, { "content-type": "application/json", "x-dnsid-decision": "deny", "cache-control": "no-store" })
        .end(JSON.stringify({ denied_by: "dnsid-edge", reason }));
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `https://localhost:${server.address().port}`;
  writeFileSync(path.join(dir, "deploy.json"), JSON.stringify({ endpoint: origin }));
});

after(() => {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function run(name, args, env = {}) {
  const options = { env: { STATE_DIR: dir, PATH: process.env.PATH, NODE_EXTRA_CA_CERTS: path.join(dir, "cert.pem"), DNSID_AGENT_ID: AGENT, DNSID_AGENT_KEY_FILE: keyFile, ...env } };
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [script(name), ...args], options);
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    return { code: error.code, output: `${error.stdout}${error.stderr}` };
  }
}

test("a signed GET verifies with the SDK, and nothing secret is printed", async () => {
  const { code, output } = await run("sign-request.mjs", ["--url", `${origin}/api/accounts?b=2&a=1`]);
  assert.equal(code, 0, output);
  assert.match(output, /-> 200 OK/);
  assert.match(output, /x-demo-bank: 1/);
  assert.match(output, new RegExp(`  agent: ${AGENT}\n`), "a 200 shows who answered");
  const sent = seen.at(-1);
  assert.match(sent["signature-input"], /"@method" "@authority" "@target-uri"/);
  assert.match(sent["signature-input"], new RegExp(`keyid="${AGENT}#`));
  for (const secret of [jwk.d, sent.signature, sent["signature-input"], sent.signature.slice(6, 40)]) {
    assert.equal(output.includes(secret), false, "the output must not carry the key or the signature");
  }
});

test("a redirect shows only the origin of its Location, no cookie even when asked for, and no body; nor does an HTML page", async () => {
  const { code, output } = await run("sign-request.mjs", ["--url", `${origin}/login-redirect`, "--header", "location", "--header", "Set-Cookie"]);
  assert.equal(code, 0, output);
  assert.match(output, /-> 302 Found\n[^]*  location: https:\/\/login\.example\.com\/<path and query not shown>\n/);
  assert.doesNotMatch(output, /nonce|sso-api|0123abcd|set-cookie|body/i);
  const page = await run("sign-request.mjs", ["--url", `${origin}/login-page?next=0123abcd`]);
  assert.match(page.output, /GET \S+\/login-page\?<query not shown> -> 200/);
  assert.doesNotMatch(page.output, /nonce|0123abcd|body/i, "no query, and no body of an HTML page");
});

test("of a JSON answer only the known marker fields are shown, each only in its own form", async () => {
  for (const target of ["/echo", "/echo-denied"]) {
    const { code, output } = await run("sign-request.mjs", ["--url", `${origin}${target}`]);
    assert.equal(code, 0, output);
    assert.doesNotMatch(output, /s3cr3t|token|body/, target);
    assert.match(output, /refused by dnsid-edge: <reason not shown>/);
  }
});

test("HEAD is signed as HEAD, and a refusal prints its reason", async () => {
  assert.match((await run("sign-request.mjs", ["--url", `${origin}/api/accounts`, "--method", "head"])).output, /HEAD .* -> 200/);
  const { code, output } = await run("sign-request.mjs", ["--url", `${origin}/api/internal`]);
  assert.equal(code, 0);
  assert.match(output, /-> 403 Forbidden/);
  assert.match(output, /refused by dnsid-edge: GOVERNANCE_REJECTED/);
});

test("the path is sent exactly as given, as curl --path-as-is sends it", async () => {
  for (const path of ["/api/./accounts", "/api/x/../accounts", "/api//accounts", "/api/accounts%2f", "/API/accounts", "/api/accounts?b=2&a=1"]) {
    const { code, output } = await run("sign-request.mjs", ["--url", `${origin}${path}`]);
    assert.equal(code, 0, output);
    assert.equal(seen.at(-1).path, path);
    assert.match(output, new RegExp(`GET ${origin}${path.replace(/\?.*/, "?<query not shown>").replace(/[.?]/g, "\\$&")} -> `));
  }
});

test("refuses what the middleware would refuse, or missing inputs, before signing", async () => {
  const before = seen.length;
  for (const [args, env, message] of [
    [["--url", `${origin}/api/accounts`, "--method", "POST"], {}, /GET or HEAD/],
    [["--url", origin.replace("https:", "http:")], {}, /must use https/],
    [["--url", "/api/accounts"], {}, /absolute URL/],
    [["--url", `${origin}/api/accounts`], { DNSID_AGENT_KEY_FILE: "" }, /DNSID_AGENT_KEY_FILE/]
  ]) {
    const { code, output } = await run("sign-request.mjs", args, env);
    assert.equal(code, 2, output);
    assert.match(output, message);
  }
  assert.equal(seen.length, before, "nothing was sent");
  assert.equal((await run("inspect-identity.mjs", [])).code, 2);
});

test("a refused connection prints its reason, also when the name has two addresses", async () => {
  // As localhost resolves on many machines: both addresses refuse, and Node reports an AggregateError with no message.
  const twoAddresses = path.join(dir, "two-addresses.mjs");
  writeFileSync(twoAddresses, `import dns from "node:dns";
const lookup = dns.lookup;
dns.lookup = (host, options, callback) => host === "localhost" && options?.all
  ? callback(null, [{ address: "127.0.0.1", family: 4 }, { address: "::1", family: 6 }])
  : lookup(host, options, callback);
`);
  const closed = await new Promise(resolve => { const probe = https.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
  for (const env of [{}, { NODE_OPTIONS: `--import ${twoAddresses}` }]) {
    const { code, output } = await run("sign-request.mjs", ["--confirm-origin", `https://localhost:${closed}`, "--url", `https://localhost:${closed}/api/accounts`], env);
    assert.equal(code, 1, output);
    assert.match(output, /sign-request failed: .*ECONNREFUSED/);
  }
});

test("refuses an unapproved origin before opening the signing key", async () => {
  const missing = path.join(dir, "missing");
  for (const [target, options, env, message] of [
    ["https://other.example", [], {}, /origin mismatch/],
    ["https://localhost:444", [], {}, /origin mismatch/],
    [origin + "/#x", [], {}, /fragment/],
    [origin.replace("//", "//user@"), [], {}, /credentials/],
    [origin, ["--confirm-origin", "https://other.example"], {}, /origin mismatch/],
    [origin, ["--confirm-origin", origin + "/path"], {}, /exact HTTPS origin/],
    [origin, [], { DEPLOY_OUT: missing }, /deployment record/]
  ]) {
    const result = await run("sign-request.mjs", ["--url", target, ...options], { DNSID_AGENT_KEY_FILE: missing, ...env });
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, message);
  }
});

test("explicitly confirmed origin works without a deployment record", async () => {
  const result = await run("sign-request.mjs", ["--confirm-origin", origin, "--url", origin + "/api/accounts"],
    { DEPLOY_OUT: path.join(dir, "missing") });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /200/);
});
