#!/usr/bin/env node
// Signs one GET or HEAD request as a DNSid agent (RFC 9421, @method,
// @authority and @target-uri) with the agent's private key file, sends it, and
// prints who answered and why. Run it in the recipe clone after `npm ci` (see
// the skill's SKILL.md, "Two locations"):
//
//   DNSID_AGENT_ID=<agent domain> DNSID_AGENT_KEY_FILE=<private key file> \
//     node scripts/sign-request.mjs --url https://<project>.vercel.app/api/accounts [--header <name>]...
//
// The URL's host is the signed @authority: use the address clients call. The
// path is sent exactly as given (dot segments, //, escapes and case kept, as
// curl --path-as-is does); it is signed as URL parsing resolves it, as the
// recipe's live test signs its path variants.
// Prints the status line, selected response headers and any named with --header
// (such as the API's own marker), and of a JSON answer that isn't a redirect only
// the known marker fields, each only in its own form: who refused and the reason
// code, or the agent the API answered (MARKERS). No other response text.
// Never prints the key, a signature, the signed headers or the query; of a
// redirect's Location only its origin (a login redirect's path and query carry a
// nonce), no Set-Cookie, and no body of a redirect or an HTML page (it can repeat it).

import https from "node:https";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { keyFileSigner } from "./lib/sign.mjs";

// Never derive the trusted origin from the request. Read it before loading a key.
function checkDestination(target, confirmed) {
  if (!/^https:\/\/[^/?#@]+/i.test(target) || /[\s\\#]/u.test(target) ||
      target.split("/")[2].includes("@") || !URL.canParse(target)) {
    throw new Error("--url must use https without credentials, whitespace or a fragment");
  }
  const url = new URL(target);
  let expected = confirmed;
  if (expected === undefined) {
    const file = process.env.DEPLOY_OUT || join(process.env.STATE_DIR || ".deploy", "deploy.json");
    try {
      expected = JSON.parse(readFileSync(file, "utf8")).endpoint;
    } catch {
      throw new Error("cannot read deployment record; set DEPLOY_OUT or supply --confirm-origin");
    }
  }
  if (typeof expected !== "string" || !expected.startsWith("https://") ||
      !URL.canParse(expected) || new URL(expected).origin !== expected) {
    throw new Error("expected an exact HTTPS origin without a path or trailing slash");
  }
  if (url.origin !== expected) throw new Error("destination origin mismatch");
}

const SHOWN_RESPONSE_HEADERS = ["x-dnsid-decision", "x-demo-bank", "cache-control", "content-type", "x-vercel-cache", "location"];
const NEVER_SHOWN = new Set(["set-cookie", "signature", "signature-input"]);
const originOf = value => { try { return `${new URL(value).origin}/<path and query not shown>`; } catch { return "<not shown>"; } };
const MARKERS = { denied_by: /^[a-z][\w.-]{0,63}$/, reason: /^[A-Z_]{1,40}$/, agent: /^(?=.{1,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/i };

function usage(message) {
  console.error(`error: ${message}`);
  console.error("usage: DNSID_AGENT_ID=<agent> DNSID_AGENT_KEY_FILE=<key file> node scripts/sign-request.mjs --url <https-url> [--confirm-origin <https-origin>] [--method GET|HEAD] [--header <name>]...");
  process.exit(2);
}

let values;
try {
  ({ values } = parseArgs({ options: { url: { type: "string" }, "confirm-origin": { type: "string" }, method: { type: "string", default: "GET" }, header: { type: "string", multiple: true, default: [] } } }));
} catch (error) {
  usage(error.message);
}

const method = values.method.toUpperCase();
if (!["GET", "HEAD"].includes(method)) usage("--method must be GET or HEAD (the middleware refuses every other method)");
let url;
try {
  url = new URL(values.url ?? "");
} catch {
  usage("--url must be an absolute URL");
}
try {
  checkDestination(values.url, values["confirm-origin"]);
} catch (error) {
  usage(error.message);
}
// The path and query as typed: URL parsing would resolve dot segments before sending.
const raw = values.url.replace(/^https:\/\/[^/?#]*/i, "");
const target = raw.startsWith("/") ? raw : "/" + raw;
const { DNSID_AGENT_ID: agent, DNSID_AGENT_KEY_FILE: keyFile } = process.env;
if (!agent || !keyFile) usage("set DNSID_AGENT_ID and DNSID_AGENT_KEY_FILE");

try {
  const signer = await keyFileSigner(keyFile);
  const signed = await signer.sign(new Request(url, { method }), { claimedDomain: agent });
  const headers = { host: url.host, "signature-input": signed.headers.get("signature-input"), signature: signed.headers.get("signature") };
  const response = await send(target, method, headers);

  console.log(`signer: ${agent}`);
  console.log(`${method} ${url.origin}${target.replace(/\?.*$/, "?<query not shown>")} -> ${response.status} ${response.statusText}`);
  const shown = [...SHOWN_RESPONSE_HEADERS, ...values.header.map(name => name.toLowerCase())];
  for (const name of new Set(shown)) {
    const value = response.headers[name];
    if (value && !NEVER_SHOWN.has(name)) console.log(`  ${name}: ${name === "location" ? originOf(value) : value}`);
  }
  let body = {};
  if (!(response.status >= 300 && response.status < 400) && /^application\/json\b/i.test(response.headers["content-type"] ?? "")) {
    try { body = JSON.parse(response.body) ?? {}; } catch { body = {}; }
  }
  const marker = name => typeof body[name] === "string" && MARKERS[name].test(body[name]) ? body[name] : undefined;
  if (marker("denied_by")) console.log(`  refused by ${marker("denied_by")}: ${marker("reason") ?? "<reason not shown>"}`);
  if (marker("agent")) console.log(`  agent: ${marker("agent")}`);
} catch (error) {
  // A refused connection is an AggregateError (one error per address tried) with an empty message.
  const reasons = [error, ...(error.errors ?? [])].map(e => e.message || e.code).filter(Boolean);
  console.error(`sign-request failed: ${[...new Set(reasons)].join("; ") || String(error)}`);
  process.exit(1);
}

/** One request with the path exactly as given: { status, statusText, headers, body }. */
function send(path, method, headers) {
  return new Promise((resolve, reject) => {
    const request = https.request({ hostname: url.hostname.replace(/^\[|\]$/g, ""), port: url.port || 443, path, method, headers, setHost: false, agent: false }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, statusText: response.statusMessage, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    request.setTimeout(30000, () => request.destroy(new Error("timeout")));
    request.end();
  });
}
