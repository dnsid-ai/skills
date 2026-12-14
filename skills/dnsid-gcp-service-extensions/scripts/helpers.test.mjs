// Run from recipe 34 after npm ci. Exercise the real wrappers without credentials or a deployment.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { existsSync } from "node:fs";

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
