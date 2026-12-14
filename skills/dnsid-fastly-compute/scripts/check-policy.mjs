#!/usr/bin/env node
// Checks the policy infra/main.tf will write to the Config Store, before any deploy: it reads the `policy` map in
// main.tf's `locals` (what an apply writes to the policy slot it writes, both slots from nothing: each slot's
// `fastly_configstore_entries` takes `local.slot_entries`) and the verifier's `origin` backend, fills in what Terraform
// would (the trusted governance input as infra/policy.tf cleans it, the restricted input or its default, the
// edgecompute.app names with a placeholder suffix), and runs the recipe's own policy loader (src/verifier/config.js)
// on them. Run it from the recipe directory after `npm ci`:
//   DNSID_TRUSTED_GOVERNANCE='<ids>' node <skill-directory>/scripts/check-policy.mjs [--tf infra/main.tf]
// Exit 0: the verifier would load this policy, and the origin backend is the origin_host entry's host; `origin` says
// whether that is Demo Bank; `warnings` lists reserved placeholder names (.example, .invalid, .test, .localhost,
// example.com/.net/.org) where real ones belong;
// `refuses_everyone` lists the routes whose list holds only .invalid names (no agent has one: a route nobody may read).
// Exit 1: an origin other than Demo Bank with DNSID_TRUSTED_GOVERNANCE unset (the sandbox default is Demo Bank's
// only), it would answer every request config_unavailable, the deploy input reaches no route or not /accounts, /accounts
// or /internal is renamed or removed (not supported), another route admits agents to Demo Bank, local.origin_host was
// changed, the origin backend lacks one of its four host fields or disagrees with origin_host, or main.tf no longer
// writes the `policy` map to the two slots as the recipe ships it (the map is missing, a slot's entries are written
// from elsewhere): that is reported, never guessed. Reads files only; prints no secrets.
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

/** A line without its trailing comment (`#` or `//`), cut only outside a quoted string: a pin's `#` stays. */
export function withoutComment(line) {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"' && line[i - 1] !== "\\") quoted = !quoted;
    else if (!quoted && (line[i] === "#" || line.startsWith("//", i))) return line.slice(0, i);
  }
  return line;
}

/** The body of a `<name> = { … }` map as main.tf's `locals` writes it (no nested map), or null. */
const localMap = (mainTf, name) => new RegExp(`^[ \\t]*${name}[ \\t]*=[ \\t]*\\{[ \\t]*\\n([\\s\\S]*?)\\n[ \\t]*\\}`, "m").exec(mainTf)?.[1] ?? null;
const squeeze = text => text.replace(/\s+/g, " ").trim();

/**
 * Where the Config Store entries come from, checked against the recipe's layout: each policy slot's
 * `fastly_configstore_entries` writes `local.slot_entries.<slot>`, which is `local.policy` for the slot an apply
 * writes (both, from nothing) and `var.kept_policy`, what Fastly serves now, for the other. Returns what differs, in
 * words: this check reads the `policy` map, so it only holds while that map is what gets written.
 */
export function layoutProblems(mainTf) {
  const problems = [];
  if (localMap(mainTf, "policy") === null) {
    problems.push("main.tf has no `policy` map in its `locals`: the Config Store entries are written from it, so there is no policy to check (the recipe before staged updates wrote them inline in `fastly_configstore_entries \"policy\"`; this check reads the recipe as it ships now)");
  }
  const slots = Object.fromEntries((localMap(mainTf, "slot_entries") ?? "").split("\n")
    .map(line => /^\s*([ab])\s*=\s*(.+)$/.exec(withoutComment(line))).filter(Boolean).map(([, slot, value]) => [slot, squeeze(value)]));
  for (const [slot, resource] of [["a", "policy"], ["b", "policy_b"]]) {
    const written = new RegExp(`resource "fastly_configstore_entries" "${resource}" \\{[^}]*?\\n\\s*entries\\s*=\\s*([^\\n]*)`).exec(mainTf)?.[1];
    const value = written === undefined ? null : squeeze(withoutComment(written));
    if (value !== `local.slot_entries.${slot}`) {
      problems.push(`fastly_configstore_entries "${resource}" ${value === null ? "is missing or has no entries" : `has entries = ${value}`}, not local.slot_entries.${slot}: the \`policy\` map this check reads isn't what that slot would get`);
    }
    const expected = `var.policy_slot == "${slot}" || var.kept_policy == null ? local.policy : var.kept_policy`;
    if (slots[slot] !== expected) {
      problems.push(`local.slot_entries.${slot} is ${slots[slot] ?? "missing"}, not the recipe's (${expected}): the \`policy\` map this check reads isn't what that slot would get`);
    }
  }
  return problems;
}

/** The entries Terraform would write, from main.tf's text; an expression it can't evaluate is reported, not guessed. */
export function policyEntries(mainTf, variablesTf, trustedGovernance, restrictedGovernance) {
  const layout = layoutProblems(mainTf);
  const body = localMap(mainTf, "policy") ?? "";
  const restricted = restrictedGovernance ?? /variable "restricted_governance" \{[\s\S]*?default\s*=\s*"([^"]*)"/.exec(variablesTf)?.[1];
  const clean = value => value?.replaceAll(" ", "").split(",").filter(Boolean).join(",");
  // local.origin_host as main.tf's locals block has it, the suffix a placeholder.
  const localOrigin = /\nlocals \{[\s\S]*?\n\s*origin_host\s*=\s*"([^"$]*(\$\{local\.suffix\}[^"$]*)?)"/.exec(mainTf)?.[1];
  const known = {
    "local.edge_host": "dnsid-edge-00000000.edgecompute.app",
    "local.origin_host": localOrigin?.replace("${local.suffix}", "00000000"),
    "local.trusted_accounts": clean(trustedGovernance),
    "local.trusted_internal": clean(restricted),
    "var.restricted_governance": restricted
  };
  const entries = {};
  const unknown = [];
  let input = null;
  for (const line of body.split("\n").map(l => withoutComment(l).trim()).filter(Boolean)) {
    const [, key, value] = /^"([^"]+)"\s*=\s*(.+)$/.exec(line) ?? [];
    if (!key) { unknown.push(line); continue; }
    const literal = /^"([^"$]*)"$/.exec(value)?.[1];
    if (literal !== undefined) entries[key] = literal;
    else if (known[value] !== undefined) entries[key] = known[value];
    else unknown.push(`${key} = ${value}`);
    if (value === "local.trusted_accounts") input = key;
  }
  // The verifier's `origin` backend: the host it connects to, checks the certificate for and sends as Host.
  const backend = /backend \{\s*name\s*=\s*"origin"([\s\S]*?)\n  \}/.exec(mainTf);
  const origin = {};
  const missing = [];
  for (const field of ORIGIN_FIELDS) {
    const value = new RegExp(`\\n\\s*${field}\\s*=\\s*(\\S+)`).exec(backend?.[1] ?? "")?.[1];
    const literal = /^"([^"$]*)"$/.exec(value ?? "")?.[1];
    origin[field] = literal ?? known[value] ?? null;
    if (value && origin[field] === null) unknown.push(`origin backend ${field} = ${value}`);
    if (backend && !value) missing.push(field);
  }
  return { entries, unknown, input, origin: backend ? origin : null, missing, localOrigin, layout };
}

const ORIGIN_FIELDS = ["address", "ssl_cert_hostname", "ssl_sni_hostname", "override_host"];
const DEMO_BANK = "dnsid-demo-bank-${local.suffix}.edgecompute.app";
// Names reserved for documentation and testing (RFC 2606, RFC 6761): no real agent or API has one.
const RESERVED = /(^|\.)(example|invalid|test|localhost)$|(^|\.)example\.(com|net|org)$/;
const ids = value => (value ?? "").split(",").map(v => v.split("#")[0].trim().toLowerCase()).filter(Boolean);
/** A list of .invalid names only: no agent has one, so the route refuses everyone, as the shipped /internal does. */
export const refusesEveryone = value => ids(value).length > 0 && ids(value).every(id => id.endsWith(".invalid"));

/** Placeholder names where real ones belong: in a list meant to admit agents, or as the origin. */
export function placeholderWarnings(entries) {
  const warnings = [];
  for (const [key, value] of Object.entries(entries).filter(([k]) => k.startsWith("trusted."))) {
    if (refusesEveryone(value)) continue;
    for (const id of ids(value).filter(id => RESERVED.test(id))) {
      warnings.push(`${key} trusts ${id}, a reserved placeholder name no real agent has: ask the user for the real governance ID`);
    }
  }
  const host = (entries.origin_host ?? "").toLowerCase();
  if (RESERVED.test(host)) warnings.push(`origin_host is ${host}, a reserved placeholder name: ask the user for the real origin host`);
  return warnings;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { tf: { type: "string", default: "infra/main.tf" } } });
  const recipe = process.cwd();
  const { loadPolicy } = await import(pathToFileURL(path.join(recipe, "src/verifier/config.js")).href).catch(error => {
    console.error(`can't load src/verifier/config.js: run it from the recipe directory after npm ci (${error.message})`);
    process.exit(2);
  });
  const governance = process.env.DNSID_TRUSTED_GOVERNANCE || "dnsid-sandbox.io";
  const { entries, unknown, input, origin, missing, localOrigin, layout } = policyEntries(readFileSync(values.tf, "utf8"), readFileSync(path.join(path.dirname(values.tf), "variables.tf"), "utf8"), governance, process.env.TF_VAR_restricted_governance);
  const out = { entries, problems: [...layout, ...unknown.map(u => `can't evaluate ${u}: use a quoted string or one of the quick start's values`)] };
  // With no policy map there is nothing to load or to compare the origin with: its absence is the one problem to fix.
  if (Object.keys(entries).length === 0 && layout.length > 0) {
    console.log(JSON.stringify({ ...out, warnings: [], ok: false }, null, 2));
    process.exit(1);
  }
  try {
    const policy = loadPolicy(key => entries[key] ?? null);
    out.routes = policy.routes.map(r => ({ path: r.prefix, trusted: r.trustedEntities }));
    out.refuses_everyone = policy.routes.filter(r => refusesEveryone(entries[`trusted.${r.name}`])).map(r => r.prefix);
    const route = input?.replace(/^trusted\./, "");
    if (!input || !policy.routes.some(r => r.name === route)) {
      out.problems.push(`DNSID_TRUSTED_GOVERNANCE feeds ${input ?? "no entry"}, which is no route's: the deploy input would do nothing`);
    } else out.deploy_input_feeds = `/${route}`;
    // deploy.sh's record, its readiness checks, the live tests and Demo Bank use /accounts and /internal.
    for (const name of ["accounts", "internal"].filter(n => !policy.routes.some(r => r.name === n))) {
      out.problems.push(`routes has no ${name}: renaming or removing the reference's /accounts or /internal isn't supported (the deployment record, its checks, the live tests and Demo Bank use both); add routes beside them`);
    }
    if (policy.routes.some(r => r.name === "internal") && !refusesEveryone(entries["trusted.internal"])) out.problems.push("trusted.internal admits agents: the live tests' denial case (EDGE-04) needs /internal to refuse the demo agent; keep only .invalid names there");
    if (input && input !== "trusted.accounts") out.problems.push(`DNSID_TRUSTED_GOVERNANCE feeds ${input}, not trusted.accounts: renaming the protected route isn't supported`);
    for (const key of Object.keys(entries).filter(k => k.startsWith("trusted.") && !policy.routes.some(r => `trusted.${r.name}` === k))) {
      out.problems.push(`${key} is ignored: ${key.slice(8)} isn't in routes`);
    }
    const demoBank = localOrigin === DEMO_BANK && entries.origin_host === "dnsid-demo-bank-00000000.edgecompute.app";
    out.origin = demoBank ? "Demo Bank (the reference's origin)" : `the user's API: ${entries.origin_host}`;
    if (demoBank) {
      for (const r of policy.routes.filter(r => !["accounts", "internal"].includes(r.name) && !refusesEveryone(entries[`trusted.${r.name}`]))) {
        out.problems.push(`${r.prefix} admits agents, but Demo Bank answers only /accounts and /internal (404 there): another route belongs to an own-API design (references/own-api.md)`);
      }
    } else if (!process.env.DNSID_TRUSTED_GOVERNANCE && input) {
      out.problems.push(`DNSID_TRUSTED_GOVERNANCE is unset: the sandbox default (every dnsid-sandbox.io agent) is for Demo Bank only, and scripts/deploy.sh refuses it for ${entries.origin_host}. DNSid shows who an agent is; which agents the API admits is its owner's choice: set it to the organizations /${input.slice(8)} must trust`);
    }
  } catch (error) {
    out.problems.push(`the verifier would refuse every request: ${error.reason ?? "error"} (${error.message})`);
  }
  if (localOrigin !== DEMO_BANK) out.problems.push(`local.origin_host is ${localOrigin ?? "missing"}, not Demo Bank's own name (${DEMO_BANK}): deploy.json's evidence URL and bypass targets are built from it, so leave it and edit the origin_host entry and the origin backend instead (references/own-api.md, step 4)`);
  if (!origin) out.problems.push("no `origin` backend in main.tf: the verifier would have nowhere to forward allowed requests");
  for (const field of missing) out.problems.push(`the origin backend has no ${field}: set all four fields to origin_host's value (references/own-api.md, step 4)`);
  for (const field of ORIGIN_FIELDS.filter(f => origin?.[f] !== null && origin?.[f] !== undefined && origin[f] !== entries.origin_host)) {
    out.problems.push(`the origin backend's ${field} is ${origin[field]} but origin_host is ${entries.origin_host}: edit both together (references/own-api.md, step 4)`);
  }
  out.warnings = placeholderWarnings(entries);
  out.ok = out.problems.length === 0;
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? 0 : 1);
}
