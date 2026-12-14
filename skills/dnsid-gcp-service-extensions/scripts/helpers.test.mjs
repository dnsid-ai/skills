// Run from recipe 34 after npm ci. Exercise the real wrappers without credentials or a deployment.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:https";
import { once } from "node:events";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";

const recipe = process.cwd();
assert.ok(existsSync("scripts/live/request.ts") && existsSync("node_modules/.package-lock.json"),
  "Run from recipe 34 after npm ci");

function refused(helper, args, message, env = {}) {
  const path = fileURLToPath(new URL(helper + ".sh", import.meta.url));
  const result = spawnSync("bash", [path, ...args], {
    cwd: import.meta.dirname,
    env: { PATH: process.env.PATH, RECIPE_DIR: recipe, ...env },
    encoding: "utf8",
    timeout: 15000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr + result.stdout, message);
}

test("inspection requires one agent", () => refused("inspect-identity", [], /usage:/));
for (const value of ["", "malformed name"]) {
  test("inspection refuses governance " + JSON.stringify(value) + " before lookup", () =>
    refused("inspect-identity", ["agent.example"], /DNSID_TRUSTED_GOVERNANCE is refused/,
      { DNSID_TRUSTED_GOVERNANCE: value }));
}
test("default signing requires a deployment record", () =>
  refused("sign-request", [], /DEPLOY_OUT is not set/));
test("the custom URL requires a method", () =>
  refused("sign-request", ["https://api.example"], /usage:/));
test("signing refuses unsupported methods", () =>
  refused("sign-request", ["POST", "https://api.example"], /GET or HEAD/));
test("signing refuses plaintext destinations", () =>
  refused("sign-request", ["HEAD", "http://api.example"], /https URL/));

test("URL mode requires a deployment or an independently confirmed HTTPS origin", () => {
  refused("sign-request", ["GET", "https://api.example/orders"], /DEPLOY_OUT or --confirm-origin/);
  for (const url of ["https://api.example.test/", "https://api.example:444/", "https://api.example@other.test/"]) {
    refused("sign-request", ["--confirm-origin", "https://api.example", "GET", url], /origin mismatch|https URL/);
  }
  refused("sign-request", ["--confirm-origin", "https://api.example/a", "GET", "https://api.example/a"], /exact HTTPS origin/);
  refused("sign-request", ["--confirm-origin", "https://api.example", "HEAD", "https://api.example:443/orders"], /DNSID_AGENT_ID/);
});

test("a deployment permits only its own origin by default, including the port", async t => {
  const { assembleDeployOut } = await import(join(recipe, "scripts/lib/deploy-tool.ts"));
  const { deployOutInputs } = await import(join(recipe, "tests/support/deploy-fixtures.ts"));
  const { selfSignedCertificate } = await import(join(recipe, "tests/support/local-https.ts"));
  const dir = mkdtempSync(join(tmpdir(), "skill-sign-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tls = selfSignedCertificate("127.0.0.1");
  let signed = false;
  const server = createServer(tls, (req, res) => {
    signed = req.url === "/orders" && !!req.headers.signature && !!req.headers["signature-input"];
    res.end("ok");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "https://127.0.0.1:" + server.address().port;
  const out = assembleDeployOut(deployOutInputs(tls.cert, origin));
  const env = { DEPLOY_OUT: join(dir, "deployment.json") };
  writeFileSync(env.DEPLOY_OUT, JSON.stringify(out));
  // Mismatches must be rejected before the helper even tries to load an agent key.
  refused("sign-request", ["GET", origin + "/orders"], /DNSID_AGENT_ID/, env);
  for (const url of ["https://127.0.0.1/orders", "https://other.example:" + server.address().port + "/orders"]) {
    refused("sign-request", ["GET", url], /deployment origin mismatch/, env);
  }

  const keyFile = join(dir, "agent.jwk");
  const key = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  writeFileSync(keyFile, JSON.stringify(key), { mode: 0o600 });
  const wrapper = fileURLToPath(new URL("sign-request.sh", import.meta.url));
  const { stdout } = await promisify(execFile)("bash", [wrapper, "GET", origin + "/orders"], {
    env: { PATH: process.env.PATH, RECIPE_DIR: recipe, ...env,
      DNSID_AGENT_ID: "buyer.example", DNSID_AGENT_KEY_FILE: keyFile },
    timeout: 15000
  });
  assert.equal(signed, true);
  assert.match(stdout, /TLS pinned/);
  assert.ok(!stdout.includes(key.d));
});

test("a separate confirmed API uses system TLS even with DEPLOY_OUT set", async t => {
  const { assembleDeployOut } = await import(join(recipe, "scripts/lib/deploy-tool.ts"));
  const { deployOutInputs } = await import(join(recipe, "tests/support/deploy-fixtures.ts"));
  const { selfSignedCertificate } = await import(join(recipe, "tests/support/local-https.ts"));
  const dir = mkdtempSync(join(tmpdir(), "confirmed-api-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tls = selfSignedCertificate("127.0.0.1");
  let signed = false;
  const server = createServer(tls, (req, res) => {
    signed = req.url === "/orders" && !!req.headers.signature;
    res.end("ok");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "https://127.0.0.1:" + server.address().port;
  const deploy = join(dir, "deployment.json");
  const cert = join(dir, "ca.pem");
  const key = join(dir, "agent.jwk");
  writeFileSync(cert, tls.cert);
  writeFileSync(key, JSON.stringify(generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" })), { mode: 0o600 });
  const other = assembleDeployOut(deployOutInputs(selfSignedCertificate("127.0.0.1").cert, "https://127.0.0.1:443"));
  writeFileSync(deploy, JSON.stringify(other));
  const wrapper = fileURLToPath(new URL("sign-request.sh", import.meta.url));
  const { stdout } = await promisify(execFile)("bash", [wrapper, "--confirm-origin", origin, "GET", origin + "/orders"], {
    env: { PATH: process.env.PATH, RECIPE_DIR: recipe, DEPLOY_OUT: deploy, NODE_EXTRA_CA_CERTS: cert,
      DNSID_AGENT_ID: "buyer.example", DNSID_AGENT_KEY_FILE: key }, timeout: 15000
  });
  assert.equal(signed, true);
  assert.doesNotMatch(stdout, /TLS pinned/);
});
