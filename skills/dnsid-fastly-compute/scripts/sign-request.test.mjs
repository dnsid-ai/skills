// The sign-one-request helper (sign-request.mjs): a correct RFC 9421 signature with the agent's key, made by the
// recipe's own signing library, and nothing secret on its output. Run from the recipe directory after `npm ci`:
//   node --test <skill-directory>/scripts/sign-request.test.mjs     (needs openssl, LibreSSL included: its one certificate is self-signed; binds only 127.0.0.1)
// The throwaway key and certificate are made in a temporary folder, removed when the tests end.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkArgs, signedRequest, summarize } from "./sign-request.mjs";

const recipe = process.cwd();
const script = fileURLToPath(new URL("./sign-request.mjs", import.meta.url));
const dir = mkdtempSync(path.join(tmpdir(), "sign-request-"));
process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
const keyFile = path.join(dir, "agent.jwk");
let jwk;
let server;
let seen;

before(async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  writeFileSync(keyFile, JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, d: jwk.d }), { mode: 0o600 });
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem")], { stdio: ["ignore", "ignore", "pipe"] });
  server = https.createServer({ key: readFileSync(path.join(dir, "key.pem")), cert: readFileSync(path.join(dir, "cert.pem")) }, (req, res) => {
    seen = { signature: req.headers.signature, input: req.headers["signature-input"] };
    res.writeHead(403, { "content-type": "application/json", "x-dnsid-decision": "deny", "x-dnsid-reason": "key_not_found" })
      .end(JSON.stringify({ denied_by: "dnsid-edge", reason: "key_not_found" }));
  });
  await new Promise((resolve, reject) => {
    server.once("error", error => reject(new Error(`can't listen on 127.0.0.1: ${error.message}`)));
    server.listen(0, "127.0.0.1", resolve);
  });
});

after(() => {
  server?.closeAllConnections?.();
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});

const b64 = s => Buffer.from(s, "base64");

describe("the sign-one-request helper", { timeout: 30_000 }, () => {
  test("signs @method, @authority and @target-uri with created and the agent's keyid, verifiable with its public key", async () => {
    const url = "https://edge.example/accounts?b=2&a=1";
    const request = await signedRequest({ recipe, agent: "agent.example", keyFile, url, confirmed: "https://edge.example" });
    const input = request.headers.get("signature-input");
    const params = /^sig1=(.*)$/.exec(input)[1];
    assert.match(params, /^\("@method" "@authority" "@target-uri"\);/);
    assert.match(params, /;keyid="agent\.example#[^"]+"/);
    const created = Number(/;created=(\d+)/.exec(params)[1]);
    assert.ok(Math.abs(created - Date.now() / 1000) < 60, "created is now");
    const base = `"@method": GET\n"@authority": edge.example\n"@target-uri": ${url}\n"@signature-params": ${params}`;
    const publicKey = await crypto.subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, { name: "Ed25519" }, false, ["verify"]);
    const signature = b64(/^sig1=:([^:]+):$/.exec(request.headers.get("signature"))[1]);
    assert.ok(await crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, new TextEncoder().encode(base)));
  });

  test("only GET or HEAD over https, with an agent, a key file and a URL", () => {
    const ok = ["--confirm-origin", "https://edge.example", "--agent", "a.example", "--key-file", keyFile, "--url", "https://edge.example/accounts"];
    assert.equal(checkArgs([...ok, "--method", "head"]).method, "HEAD");
    assert.throws(() => checkArgs([...ok, "--method", "POST"]), /GET or HEAD/);
    assert.throws(() => checkArgs(["--agent", "a.example", "--key-file", keyFile, "--url", "http://edge.example/accounts"]), /https/);
    assert.throws(() => checkArgs(["--agent", "a.example", "--url", "https://edge.example/"]), /required/);
  });

  test("an explicit confirmation must match the exact HTTPS origin", async () => {
    const args = ["--agent", "a.example", "--key-file", keyFile, "--confirm-origin", "https://edge.example", "--url"];
    assert.equal(checkArgs([...args, "https://edge.example:443/accounts"]).method, "GET");
    for (const url of ["https://other.example", "https://edge.example:444", "https://user@edge.example", "https://edge.example/#x"]) {
      assert.throws(() => checkArgs([...args, url]), /origin mismatch|credentials/);
    }
    await assert.rejects(signedRequest({ recipe: dir, url: "https://other.example", confirmed: "https://edge.example" }), /origin mismatch/);
  });

  test("the command refuses missing, malformed or mismatched deployment records before key access", () => {
    const record = path.join(dir, "wrong.json");
    const args = [script, "--agent", "a.example", "--key-file", path.join(dir, "missing"), "--url", "https://edge.example/accounts"];
    for (const endpoint of [undefined, "https://other.example", "https://edge.example:8443", "https://edge.example/path"]) {
      if (endpoint) writeFileSync(record, JSON.stringify({ endpoint }));
      assert.throws(() => execFileSync(process.execPath, args, { env: { DEPLOY_OUT: record }, stdio: "pipe" }),
        e => e.status === 2 && /deployment record|origin mismatch|exact HTTPS origin/.test(e.stderr.toString()));
    }
  });

  test("a 403's producer and reason are reported; nothing else of the body", async () => {
    const res = new Response(JSON.stringify({ denied_by: "demo-bank", reason: "account_not_owned", secret: "x" }), { status: 403 });
    assert.deepEqual(await summarize(res), { status: 403, denied_by: "demo-bank", reason: "account_not_owned" });
    assert.deepEqual(await summarize(new Response("{\"accounts\":[]}", { status: 200, headers: { "x-dnsid-decision": "allow" } })),
      { status: 200, "x-dnsid-decision": "allow" });
  });

  test("the command sends one signed request and prints neither the key nor the signature", async () => {
    const url = `https://127.0.0.1:${server.address().port}/accounts`;
    const record = path.join(dir, "deploy.json");
    writeFileSync(record, JSON.stringify({ endpoint: new URL(url).origin }));
    const { stdout, stderr } = await new Promise((resolve, reject) => execFile(process.execPath,
      [script, "--agent", "agent.example", "--key-file", keyFile, "--url", url],
      { cwd: recipe, env: { ...process.env, DEPLOY_OUT: record, NODE_EXTRA_CA_CERTS: path.join(dir, "cert.pem") }, timeout: 20_000 },
      (error, out, err) => error ? reject(new Error(`${error.message}\n${err}`)) : resolve({ stdout: out, stderr: err })));
    const printed = JSON.parse(stdout);
    assert.deepEqual([printed.status, printed["x-dnsid-reason"], printed.denied_by, printed.reason], [403, "key_not_found", "dnsid-edge", "key_not_found"]);
    assert.ok(seen.signature && seen.input, "the request was signed");
    const value = /^sig1=:([^:]+):$/.exec(seen.signature)[1];
    for (const secret of [value, jwk.d]) assert.ok(!stdout.includes(secret) && !stderr.includes(secret), "nothing secret printed");
  });

  test("only a failure to load the recipe's library says to run it from the recipe directory; a network error names its cause", async () => {
    const closed = https.createServer();
    const port = await new Promise(resolve => closed.listen(0, "127.0.0.1", () => resolve(closed.address().port)));
    await new Promise(resolve => closed.close(resolve));
    const run = (cwd, file) => new Promise(resolve => execFile(process.execPath,
      [script, "--confirm-origin", `https://127.0.0.1:${port}`, "--agent", "agent.example", "--key-file", file, "--url", `https://127.0.0.1:${port}/accounts`], { cwd, timeout: 20_000 },
      (error, out, err) => resolve({ code: error?.code, err })));
    const missingKey = await run(recipe, path.join(dir, "missing.jwk"));
    assert.equal(missingKey.code, 1);
    assert.doesNotMatch(missingKey.err, /recipe directory/);
    const refused = await run(recipe, keyFile);
    assert.match(refused.err, /^sign-request failed: fetch failed \(connect ECONNREFUSED 127\.0\.0\.1:\d+\)/);
    assert.doesNotMatch(refused.err, /recipe directory/);
    const elsewhere = await run(dir, keyFile);
    assert.match(elsewhere.err, /can't load scripts\/lib\/sign\.mjs: run it from the recipe directory/);
  });
});
