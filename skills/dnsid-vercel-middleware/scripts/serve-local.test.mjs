// serve-local.mjs, with the recipe's own routes: unsigned and other spellings
// refused by the middleware, a signed request answered by Demo Bank, and an
// import from outside the upload caught by --check. Run in the recipe clone
// after `npm ci`, with the scripts copied into its scripts/ (needs openssl; no
// network):
//   node --test scripts/serve-local.test.mjs
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { accountOf } from "../demo-bank/bank.mjs";

const script = name => path.join(import.meta.dirname, name);
const env = { PATH: process.env.PATH, TMPDIR: tmpdir(), DNSID_TRUSTED_GOVERNANCE: "partner.example.com" };
let server;
let origin;
let ca;
let agent;
let signEnv;

before(async () => {
  server = spawn(process.execPath, [script("serve-local.mjs"), "--port", "0"], { env });
  let output = "";
  await new Promise((resolve, reject) => {
    server.stdout.on("data", chunk => {
      output += chunk;
      if (/^signed: .*\n/m.test(output)) resolve();
    });
    server.on("exit", code => reject(new Error(`serve-local exited ${code}: ${output}`)));
  });
  origin = output.match(/serving (\S+)/)[1];
  const cert = output.match(/--cacert (\S+)/)[1];
  ca = readFileSync(cert);
  let keyFile;
  [, agent, keyFile] = output.match(/DNSID_AGENT_ID=(\S+) DNSID_AGENT_KEY_FILE=(\S+)/);
  assert.equal(output.includes(JSON.parse(readFileSync(keyFile, "utf8")).d), false, "the key is never printed");
  assert.ok(keyFile.startsWith(tmpdir()), "its files go to TMPDIR, outside the recipe folder");
  signEnv = { PATH: process.env.PATH, TMPDIR: env.TMPDIR, NODE_EXTRA_CA_CERTS: cert, DNSID_AGENT_ID: agent, DNSID_AGENT_KEY_FILE: keyFile };
});

after(() => server?.kill());

/** Another server with `extra` settings, started, its log so far; the caller kills it. */
async function start(extra) {
  const child = spawn(process.execPath, [script("serve-local.mjs"), "--port", "0"], { env: { ...env, ...extra } });
  const output = await new Promise((resolve, reject) => {
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; if (/^signed: .*\n/m.test(text)) resolve(text); });
    child.on("exit", code => reject(new Error(`serve-local exited ${code}: ${text}`)));
  });
  const [, at] = output.match(/serving (\S+)/);
  const [, cert] = output.match(/--cacert (\S+)/);
  const [, signer, keyFile] = output.match(/DNSID_AGENT_ID=(\S+) DNSID_AGENT_KEY_FILE=(\S+)/);
  const signed = async urlPath => (await promisify(execFile)(process.execPath, [script("sign-request.mjs"), "--confirm-origin", at, "--url", `${at}${urlPath}`],
    { env: { ...signEnv, NODE_EXTRA_CA_CERTS: cert, DNSID_AGENT_ID: signer, DNSID_AGENT_KEY_FILE: keyFile } })).stdout;
  return { child, output, cert, signed };
}

/** An unsigned GET with the path exactly as given: { status, headers, body }. */
function get(urlPath) {
  return new Promise((resolve, reject) => {
    https.get({ hostname: "localhost", port: new URL(origin).port, path: urlPath, ca }, response => {
      let body = "";
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body }));
    }).on("error", reject);
  });
}

async function sign(urlPath, ...args) {
  return (await promisify(execFile)(process.execPath, [script("sign-request.mjs"), "--confirm-origin", origin, "--url", `${origin}${urlPath}`, ...args], { env: signEnv })).stdout;
}

test("unsigned: the middleware refuses the route, and every other spelling", async () => {
  for (const [urlPath, reason] of [
    ["/api/accounts", "SIGNATURE_INVALID"], ["/api/%61ccounts", "ROUTE_NOT_ALLOWED"], ["/API/accounts", "ROUTE_NOT_ALLOWED"],
    ["/api//accounts", "ROUTE_NOT_ALLOWED"], ["/api/accounts/", "ROUTE_NOT_ALLOWED"], ["/api/accounts.js", "ROUTE_NOT_ALLOWED"],
    // URL parsing resolves dot segments before the middleware sees the path, as on Vercel.
    ["/api/./accounts", "SIGNATURE_INVALID"], ["/api/x/../accounts", "SIGNATURE_INVALID"]
  ]) {
    const { status, headers, body } = await get(urlPath);
    assert.equal(status, 403, urlPath);
    assert.equal(headers["x-dnsid-decision"], "deny", urlPath);
    assert.deepEqual(JSON.parse(body), { denied_by: "dnsid-edge", reason }, urlPath);
  }
});

test("signed by the stand-in agent: Demo Bank answers, with its own refusals and the internal route's trust list", async () => {
  const list = await sign("/api/accounts", "--header", "Date");
  assert.match(list, /-> 200 OK/);
  assert.match(list, /x-demo-bank: 1/);
  assert.match(list, /date: /, "a header named with --header is shown");
  assert.match(list, new RegExp(`  agent: ${agent.replace(/\./g, "\\.")}\n`));
  assert.match(await sign(`/api/accounts/${accountOf(agent).id}`, "--method", "HEAD"), /HEAD .* -> 200 OK/);
  assert.match(await sign("/api/accounts/acct-treasury"), /refused by demo-bank: NOT_ENTITLED/);
  assert.match(await sign("/api/internal"), /refused by dnsid-edge: GOVERNANCE_REJECTED/);
});

test("with the first organization pinned, the stand-in agent still gets through; an invalid setting stops --check", async () => {
  const pinned = await start({ DNSID_ENTITY_KEY_PINS: `partner.example.com=${"A".repeat(43)}` });
  try {
    assert.match(await pinned.signed("/api/accounts"), /-> 200 OK/);
  } finally {
    pinned.child.kill();
  }
  for (const [setting, message] of [[{ DNSID_DNSSEC_MODE: "off" }, /invalid configuration: .*dnssecMode/], [{ DNSID_TRUSTED_GOVERNANCE: "" }, /invalid configuration: trustedEntities: required/],
    [{ DNSID_SIGNATURE_MAX_AGE: "60" }, /invalid configuration: DNSID_SIGNATURE_MAX_AGE is not a setting \(did you mean DNSID_SIGNATURE_MAX_AGE_SECONDS\?\)/]]) {
    const result = await promisify(execFile)(process.execPath, [script("serve-local.mjs"), "--check"], { env: { ...env, ...setting } })
      .then(() => ({ code: 0, stderr: "" }), error => ({ code: error.code, stderr: error.stderr }));
    assert.equal(result.code, 1, JSON.stringify(setting));
    assert.match(result.stderr, message);
  }
  const { stdout } = await promisify(execFile)(process.execPath, [script("serve-local.mjs"), "--check"], { env: { ...env, DNSID_SIGNATURE_MAX_AGE_SECONDS: "60" } });
  assert.match(stdout, /DNSID_SIGNATURE_MAX_AGE_SECONDS=60 \(set\)\n.*DNSID_MAX_EVIDENCE_AGE_MS=300000 \(default\)/);
});

test("DNSSEC required: said at start, and the stand-in agent refused as the deployed SDK refuses it, never allowed", async () => {
  const strict = await start({ DNSID_DNSSEC_MODE: "required" });
  try {
    assert.match(strict.output, /WARNING: DNSID_DNSSEC_MODE=required refuses EVERY agent/);
    assert.match(await strict.signed("/api/accounts"), /-> 403 Forbidden[^]*refused by dnsid-edge: IDENTITY_UNVERIFIED/);
  } finally {
    strict.child.kill();
  }
});

test("its certificate names its curve even with an openssl that defaults to explicit parameters (LibreSSL, macOS's)", async () => {
  const bin = mkdtempSync(path.join(tmpdir(), "serve-local-bin-"));
  try {
    const real = execFileSync("sh", ["-c", "command -v openssl"], { encoding: "utf8" }).trim();
    writeFileSync(path.join(bin, "openssl"), `#!/bin/sh\ncase " $* " in *ec_param_enc:named_curve*) exec ${real} "$@";; esac\nexec ${real} "$@" -pkeyopt ec_param_enc:explicit\n`, { mode: 0o755 });
    const libre = await start({ PATH: `${bin}:${process.env.PATH}` });
    const text = execFileSync(real, ["x509", "-in", libre.cert, "-noout", "-text"], { encoding: "utf8" });
    libre.child.kill();
    assert.match(text, /ASN1 OID: prime256v1/);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test("a port in use: a plain message and exit 1, no stack trace", async () => {
  const port = new URL(origin).port;
  const result = await promisify(execFile)(process.execPath, [script("serve-local.mjs"), "--port", port], { env })
    .then(() => ({ code: 0, stderr: "" }), error => ({ code: error.code, stderr: error.stderr }));
  assert.equal(result.code, 1);
  assert.equal(result.stderr, `serve-local: port ${port} is in use; choose another with --port <n>\n`);
});

test("--check loads every handler from the upload only: code outside it, or another handler form, fails", async () => {
  const copy = mkdtempSync(path.join(tmpdir(), "serve-local-test-"));
  try {
    const recipe = path.resolve(import.meta.dirname, "..");
    for (const name of ["middleware.js", "api", "src", "demo-bank", "infra", "package.json", ".vercelignore", "scripts"]) cpSync(path.join(recipe, name), path.join(copy, name), { recursive: true });
    symlinkSync(path.join(recipe, "node_modules"), path.join(copy, "node_modules"), "dir");
    const check = () => promisify(execFile)(process.execPath, ["scripts/serve-local.mjs", "--check"], { cwd: copy, env })
      .then(() => ({ code: 0, output: "" }), error => ({ code: error.code, output: error.stderr }));

    assert.equal((await check()).code, 0);
    mkdirSync(path.join(copy, "lib"));
    writeFileSync(path.join(copy, "lib", "orders.mjs"), "export const orders = () => new Response(\"[]\");\n");
    writeFileSync(path.join(copy, "api", "orders.js"), "import { orders } from \"../lib/orders.mjs\";\nexport default { fetch: orders };\n");
    let result = await check();
    assert.equal(result.code, 1);
    assert.match(result.output, /api\/orders\.js: Cannot find module .*lib\/orders\.mjs/);

    writeFileSync(path.join(copy, "api", "orders.js"), "export function GET() { return new Response(\"[]\"); }\n");
    result = await check();
    assert.equal(result.code, 1);
    assert.match(result.output, /api\/orders\.js: not the recipe's handler form/);

    // A variable the handlers read that a deployment won't set is named, though the shell has it.
    writeFileSync(path.join(copy, "api", "orders.js"), "export default { fetch: () => new Response(process.env.ORDERS_API_KEY ? \"[]\" : null, { status: 503 }) };\n");
    const { stdout } = await promisify(execFile)(process.execPath, ["scripts/serve-local.mjs", "--check"], { cwd: copy, env: { ...env, ORDERS_API_KEY: "x" } });
    assert.match(stdout, /WARNING: the uploaded code reads ORDERS_API_KEY \(api\/orders\.js\), which a deployment won't set: removed here too/);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
