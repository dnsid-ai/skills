// The policy check (check-policy.mjs) on edited copies of the reference's infra/main.tf, through the recipe's own policy
// loader. Run from the recipe directory after `npm ci` (an edited copy is fine: the tests carry the reference's blocks):
//   node --test <skill-directory>/scripts/check-policy.test.mjs
// The edited copies are made in a temporary folder, removed when the tests end. One test reads the recipe's own
// infra/main.tf as it is in that directory, so a change to where the recipe keeps its policy fails here.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-policy.mjs", import.meta.url));
const dir = mkdtempSync(path.join(tmpdir(), "check-policy-"));
process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
// The reference as shipped: infra/variables.tf's restricted governance; infra/main.tf's locals (the `policy` map and
// the two slots it is written to), the two slots' Config Store entries and the origin backend.
writeFileSync(path.join(dir, "variables.tf"), 'variable "restricted_governance" {\n  type    = string\n  default = "restricted.dnsid-edge.invalid"\n}\n');
const reference = `
locals {
  suffix      = random_id.suffix.hex
  edge_host   = "dnsid-edge-\${local.suffix}.edgecompute.app"
  origin_host = "dnsid-demo-bank-\${local.suffix}.edgecompute.app"
  # The policy this apply writes, to the slot var.policy_slot names.
  policy = {
    "host"             = local.edge_host
    "origin_host"      = local.origin_host
    "routes"           = "accounts,internal"
    "trusted.accounts" = local.trusted_accounts
    "trusted.internal" = local.trusted_internal
  }
  slot_entries = {
    a = var.policy_slot == "a" || var.kept_policy == null ? local.policy : var.kept_policy
    b = var.policy_slot == "b" || var.kept_policy == null ? local.policy : var.kept_policy
  }
}

resource "fastly_configstore_entries" "policy" {
  store_id       = fastly_configstore.policy.id
  manage_entries = true
  entries        = local.slot_entries.a
}

resource "fastly_configstore_entries" "policy_b" {
  store_id       = fastly_configstore.policy_b.id
  manage_entries = true
  entries        = local.slot_entries.b
}

resource "fastly_service_compute" "verifier" {
  # The origin: Demo Bank. Another API here is design work first: it must refuse calls around the verifier, and the
  # origin secret reaches only Compute services linked to this Secret Store (docs/configuration.md, "Your own API").
  backend {
    name                  = "origin"
    address               = local.origin_host
    port                  = 443
    use_ssl               = true
    ssl_cert_hostname     = local.origin_host
    ssl_sni_hostname      = local.origin_host
    override_host         = local.origin_host
    min_tls_version       = "1.2"
  }
}
`;

/** The check's exit code and JSON for one main.tf (the recipe's own with no file given), run from the recipe directory. */
function run(tf, governance = "dnsid-sandbox.io", restricted) {
  const env = { ...process.env, DNSID_TRUSTED_GOVERNANCE: governance };
  if (restricted === undefined) delete env.TF_VAR_restricted_governance;
  else env.TF_VAR_restricted_governance = restricted;
  try {
    return { code: 0, ...JSON.parse(execFileSync(process.execPath, [script, ...(tf ? ["--tf", tf] : [])], { env, stdio: ["ignore", "pipe", "pipe"] })) };
  } catch (error) {
    assert.ok(String(error.stdout).trim().startsWith("{"), `the check printed no result: ${String(error.stderr).trim().split("\n")[0]}`);
    return { code: error.status, ...JSON.parse(error.stdout) };
  }
}

/** The check on a main.tf with this text. */
function checkText(tf, governance, restricted) {
  writeFileSync(path.join(dir, "main.tf"), tf);
  return run(path.join(dir, "main.tf"), governance, restricted);
}

function check(edits, governance = "dnsid-sandbox.io") {
  let tf = reference;
  for (const [from, to] of edits) {
    assert.ok(tf.includes(from), `main.tf has ${from}`);
    tf = tf.replaceAll(from, to);
  }
  return checkText(tf, governance);
}

const ROUTES = '"routes"           = "accounts,internal"';
const INPUT = '"trusted.accounts" = local.trusted_accounts';
const ORIGIN = '"origin_host"      = local.origin_host';
const BACKEND = ["address               = local.origin_host", "ssl_cert_hostname     = local.origin_host", "ssl_sni_hostname      = local.origin_host", "override_host         = local.origin_host"];
const own = host => [[ORIGIN, `"origin_host" = "${host}"`], ...BACKEND.map(line => [line, line.replace("local.origin_host", `"${host}"`)])];

describe("the policy check", () => {
  test("the reference's policy loads, and the deploy input feeds /accounts", () => {
    const out = check([]);
    assert.deepEqual([out.code, out.ok, out.deploy_input_feeds, out.routes.map(r => r.path)], [0, true, "/accounts", ["/accounts", "/internal"]]);
  });

  test("the recipe's own infra/main.tf, as it is in this directory: its policy is found where the recipe keeps it", t => {
    const real = readFileSync("infra/main.tf", "utf8");
    const out = run(null);
    // Wherever the recipe moves its policy, the check must still find it: an empty result or a layout problem fails.
    assert.deepEqual(out.problems.filter(p => /`policy` map/.test(p)), [], "the policy map is read and is what both slots are written from");
    assert.deepEqual(Object.keys(out.entries).filter(k => ["host", "origin_host", "routes"].includes(k)), ["host", "origin_host", "routes"]);
    // Not edited (as the recipe ships and its CI runs it): the same result as these tests' copy of the reference.
    const policyMap = text => /\n {2}policy = \{[\s\S]*?\n {2}\}/.exec(text)?.[0];
    if (policyMap(real) === policyMap(reference) && BACKEND.every(line => real.includes(line))) assert.deepEqual(out, check([]));
    else t.diagnostic("infra/main.tf is edited here: only that its policy is found was checked");
  });

  test("a main.tf that doesn't write the policy map to the two slots is reported, never read as if it did", () => {
    // The recipe before staged updates: the entries inline in the resource, no `policy` map.
    const before = reference.replace(/\n {2}# The policy this apply[\s\S]*?\n {2}slot_entries = \{[\s\S]*?\n {2}\}/, "")
      .replace("  entries        = local.slot_entries.a", '  entries = {\n    "routes" = "accounts,internal"\n  }');
    assert.ok(!before.includes("policy = {") && before.includes("entries = {"), "the earlier layout");
    const inline = checkText(before);
    assert.deepEqual([inline.code, inline.ok, inline.entries], [1, false, {}]);
    assert.match(inline.problems[0], /^main\.tf has no `policy` map in its `locals`/);
    // A slot written from elsewhere, and a slot expression that isn't the recipe's.
    const elsewhere = check([["  entries        = local.slot_entries.b", "  entries        = local.other"]]);
    assert.equal(elsewhere.code, 1);
    assert.match(elsewhere.problems.join("\n"), /fastly_configstore_entries "policy_b" has entries = local\.other, not local\.slot_entries\.b/);
    const expression = check([['a = var.policy_slot == "a" || var.kept_policy == null ? local.policy : var.kept_policy', "a = local.policy"]]);
    assert.equal(expression.code, 1);
    assert.match(expression.problems.join("\n"), /local\.slot_entries\.a is local\.policy, not the recipe's/);
  });

  test("renaming the protected route is reported as not supported, even with its trusted key renamed", () => {
    const out = check([[ROUTES, '"routes" = "v1,internal"'], [INPUT, '"trusted.v1" = local.trusted_accounts']], "gov.example");
    assert.equal(out.code, 1);
    assert.match(out.problems.join("\n"), /routes has no accounts: renaming or removing the reference's \/accounts or \/internal isn't supported/);
    assert.match(out.problems.join("\n"), /feeds trusted\.v1, not trusted\.accounts: renaming the protected route isn't supported/);
  });

  test("a restricted governance override can open /internal despite the Terraform default", () => {
    const value = " team.example.org, ,other.example.org ";
    const out = checkText(reference, "gov.example", value);
    assert.equal(out.code, 1);
    assert.equal(out.entries["trusted.internal"], "team.example.org,other.example.org");
    assert.deepEqual(out.refuses_everyone, []);
    assert.match(out.problems.join("\n"), /trusted\.internal admits agents/);
    const raw = checkText(reference.replace("local.trusted_internal", "var.restricted_governance"), "gov.example", "team.example.org");
    assert.equal(raw.entries["trusted.internal"], "team.example.org");
    assert.equal(raw.code, 1);
    assert.equal(checkText(reference, "gov.example", "").code, 1);
  });

  test("a /internal that admits agents is reported: the live tests need it to refuse the demo agent", () => {
    const out = check([['"trusted.internal" = local.trusted_internal', '"trusted.internal" = "partner.example.org"']], "gov.example");
    assert.equal(out.code, 1);
    assert.match(out.problems.join("\n"), /trusted\.internal admits agents: .*EDGE-04/);
  });

  test("another admitting route: refused with Demo Bank, which answers 404 there; with the user's API it loads, the deploy input feeding only /accounts", () => {
    const reports = [ROUTES, '"routes" = "accounts,reports,internal"\n    "trusted.reports" = "bank.example.net,partner.example.org"'];
    const bank = check([reports], "gov-a.example.net");
    assert.equal(bank.code, 1);
    assert.match(bank.problems.join("\n"), /\/reports admits agents, but Demo Bank answers only \/accounts and \/internal/);
    const out = check([reports, ...own("api.bank.example.net")], "gov-a.example.net");
    assert.deepEqual([out.code, out.deploy_input_feeds, out.routes.map(r => r.trusted.map(t => t.governanceId).join(","))],
      [0, "/accounts", ["gov-a.example.net", "bank.example.net,partner.example.org", "restricted.dnsid-edge.invalid"]]);
  });

  test("the origin is read from main.tf: local.origin_host changed is a problem, not Demo Bank", () => {
    const out = check([['origin_host = "dnsid-demo-bank-${local.suffix}.edgecompute.app"', 'origin_host = "api.bank.example.net"']], "bank.example.net");
    assert.equal(out.code, 1);
    assert.notEqual(out.origin, "Demo Bank (the reference's origin)");
    assert.match(out.problems.join("\n"), /local\.origin_host is api\.bank\.example\.net, not Demo Bank's own name/);
  });

  test("the user's API with DNSID_TRUSTED_GOVERNANCE unset: refused, since the sandbox default is Demo Bank's only; given, it loads", () => {
    const unset = check(own("api.bank.example.net"), "");
    assert.deepEqual([unset.code, unset.origin], [1, "the user's API: api.bank.example.net"]);
    assert.match(unset.problems.join("\n"), /DNSID_TRUSTED_GOVERNANCE is unset: the sandbox default \(every dnsid-sandbox\.io agent\) is for Demo Bank only, and scripts\/deploy\.sh refuses it for api\.bank\.example\.net\. DNSid shows who an agent is; which agents the API admits is its owner's choice/);
    assert.equal(check(own("api.bank.example.net"), "partners.example.net").code, 0, "given explicitly");
    assert.deepEqual([check([], "").code, check([], "").warnings], [0, []], "not with Demo Bank, the quick start's sample");
  });

  test("/internal removed with its trust entry: reported as not supported, and the other checks still run", () => {
    const out = check([[ROUTES, '"routes" = "accounts"'], ['"trusted.internal" = local.trusted_internal', ""]]);
    assert.deepEqual([out.code, out.routes.map(r => r.path), out.origin], [1, ["/accounts"], "Demo Bank (the reference's origin)"]);
    assert.deepEqual(out.problems, ["routes has no internal: renaming or removing the reference's /accounts or /internal isn't supported (the deployment record, its checks, the live tests and Demo Bank use both); add routes beside them"]);
  });

  test("a renamed route whose trusted key wasn't renamed: every request refused", () => {
    const out = check([[ROUTES, '"routes" = "v1,internal"']]);
    assert.equal(out.code, 1);
    assert.match(out.problems.join("\n"), /refuse every request: config_unavailable .*trusted\.v1 is empty/);
  });

  test("the deploy input left on a key that is no route's is reported, not silently ignored", () => {
    const out = check([[ROUTES, '"routes" = "v1,internal"\n    "trusted.v1" = "gov.example"']]);
    assert.equal(out.code, 1);
    assert.match(out.problems.join("\n"), /feeds trusted\.accounts, which is no route's/);
  });

  for (const [name, edits, governance] of [
    ["a route name with a slash", [[ROUTES, '"routes" = "v1/accounts,internal"']]],
    ["an origin_host with a scheme", [[ORIGIN, '"origin_host" = "https://api.example.com"']]],
    ["a malformed pin in the deploy input", [], "gov.example#short"]
  ]) {
    test(`${name}: config_unavailable`, () => {
      const out = check(edits, governance);
      assert.equal(out.code, 1);
      assert.match(out.problems.join("\n"), /config_unavailable/);
    });
  }

  test("an own origin with the entry and all four backend fields edited together loads", () => {
    const out = check(own("api.bank.example.net"), "bank.example.net");
    assert.deepEqual([out.code, out.problems], [0, []]);
    assert.deepEqual(out.warnings.map(w => w.split(",")[0]).sort(),
      ["origin_host is api.bank.example.net", "trusted.accounts trusts bank.example.net"]);
  });

  for (const [name, edits] of [
    ["the entry edited but not the backend", [[ORIGIN, '"origin_host" = "api.bank.example.net"']]],
    ["the backend edited but not the entry", own("api.bank.example.net").slice(1)],
    ["one backend field left on Demo Bank", own("api.bank.example.net").slice(0, 4)]
  ]) {
    test(`${name}: reported`, () => {
      const out = check(edits);
      assert.equal(out.code, 1);
      assert.match(out.problems.join("\n"), /the origin backend's \w+ is .* but origin_host is .*: edit both together/);
    });
  }

  test("a backend host field that is missing is reported, not skipped", () => {
    for (const line of BACKEND) {
      const out = check([[line, ""]]);
      assert.equal(out.code, 1, line);
      assert.match(out.problems.join("\n"), new RegExp(`the origin backend has no ${line.split(" ")[0]}`));
    }
  });

  test("placeholder names in an admitting list or as the origin are warned about; a route that refuses everyone isn't", () => {
    const clean = check(own("orders-origin.example.net"), "bank.example.net,partner.example,stub.invalid");
    assert.equal(clean.code, 0);
    assert.deepEqual(clean.warnings.map(w => w.split(",")[0]), [
      "trusted.accounts trusts bank.example.net", "trusted.accounts trusts partner.example", "trusted.accounts trusts stub.invalid", "origin_host is orders-origin.example.net"]);
    assert.ok(!clean.warnings.some(w => w.includes("trusted.internal")));
    assert.deepEqual(clean.refuses_everyone, ["/internal"]);
  });

  test("a route nobody may read, added beside the reference's, is reported as refusing everyone and not warned about", () => {
    const out = check([[ROUTES, '"routes" = "accounts,suppliers,internal"\n    "trusted.suppliers" = "nobody.dnsid-edge.invalid"']], "bank.example.net");
    assert.deepEqual([out.code, out.refuses_everyone, out.deploy_input_feeds], [0, ["/suppliers", "/internal"], "/accounts"]);
    assert.deepEqual(out.warnings.map(w => w.split(",")[0]), ["trusted.accounts trusts bank.example.net"]);
  });

  test("a pinned quoted literal keeps its pin, and a trailing comment is ignored", () => {
    const pin = `${"Ab_-".repeat(10)}xyE`;
    const out = check([[ROUTES, `"routes" = "accounts,reports,internal"\n    "trusted.reports" = "bank.example.net#${pin}" # the partner's pinned key`], ...own("api.bank.example.net")], "gov-a.example.net");
    assert.equal(out.code, 0, JSON.stringify(out.problems));
    assert.deepEqual(out.routes[1].trusted, [{ governanceId: "bank.example.net", entityKeyThumbprints: [pin] }]);
  });

  test("an expression it can't evaluate is reported", () => {
    const out = check([[ORIGIN, '"origin_host" = var.api_host']]);
    assert.equal(out.code, 1);
    assert.match(out.problems.join("\n"), /can't evaluate origin_host = var\.api_host/);
  });
});
