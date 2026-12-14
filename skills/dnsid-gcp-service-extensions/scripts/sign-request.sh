#!/usr/bin/env bash
# Signs one request as DNSID_AGENT_ID with the private key at DNSID_AGENT_KEY_FILE (the SDK's own RFC 9421 signing,
# covering @method, @authority and @target-uri), sends it, and prints what was sent and what came back; never the key,
# its file's contents or the signature values.
#
#   RECIPE_DIR=<clone>/recipes/34-gcp-service-extensions DEPLOY_OUT=<deploy-out.json> DNSID_AGENT_ID=<agent> \
#     DNSID_AGENT_KEY_FILE=<private key file> scripts/sign-request.sh
#   RECIPE_DIR=… DEPLOY_OUT=… DNSID_AGENT_ID=<agent> DNSID_AGENT_KEY_FILE=<private key file> scripts/sign-request.sh GET|HEAD <https URL>
#
# With no arguments: GET /accounts on the deployment (DEPLOY_OUT, which scripts/deploy.sh writes), over TLS pinned to its
# certificate, checked. It prints, when it works:
#   ✓ as expected: 200 with Demo Bank's data, served for <agent>
# and exits 0; 1 for any other answer (printed).
# Custom URLs default to the deployment's exact HTTPS origin. For a separate API,
# first confirm the exact origin with the user, then pass --confirm-origin <origin>
# before GET|HEAD. System TLS trust applies off deployment. Output includes a body excerpt.
# Exit 2 for a missing or invalid input. It doesn't print a curl command: a signature is only good for its URL and for
# the next five minutes, and its values are never shown.
set -euo pipefail
recipe="${RECIPE_DIR:-.}"
[ -f "$recipe/scripts/live/request.ts" ] || { echo "RECIPE_DIR is not recipe 34 (no scripts/live/request.ts): set it to the recipe directory" >&2; exit 2; }
# Paths given relative to where this runs, kept so after the cd.
for v in DEPLOY_OUT DNSID_AGENT_KEY_FILE; do
  case "${!v:-/}" in /*) ;; *) export "$v=$PWD/${!v}" ;; esac
done
cd "$recipe"
# The recipe's pinned dependencies, installed when missing.
if [ ! -f node_modules/.package-lock.json ]; then
  echo "== installing the recipe's pinned dependencies (npm ci)" >&2
  npm ci --no-audit --no-fund --loglevel=error > /dev/null
fi
if [ $# -eq 0 ]; then exec node scripts/live/request.ts signed; fi
# Use one validated deployment record for both destination checking and TLS pinning.
exec node --input-type=module - "$@" <<'NODE'
import { readDeployOut, DeployOutError } from "./scripts/lib/deploy-out.ts";
import { RequestInputError, runStep } from "./scripts/live/request.ts";
import { SignerError } from "./scripts/live/signer.ts";
const args = process.argv.slice(2);
const confirmed = args[0] === "--confirm-origin" ? args.splice(0, 2)[1] : undefined;
function refuse(reason) {
  console.error(reason);
  process.exit(2);
}
if (args.length !== 2) refuse("usage: sign-request.sh [--confirm-origin <origin>] GET|HEAD <https URL>");
const [method, target] = args;
if (!["GET", "HEAD"].includes(method)) refuse("url needs GET or HEAD");
if (!URL.canParse(target)) refuse("expected an https URL");
const url = new URL(target);
if (url.protocol !== "https:" || url.username || url.password || target.includes("#")) {
  refuse("expected an https URL without credentials or fragment");
}
try {
  const file = process.env.DEPLOY_OUT?.trim();
  const out = file ? readDeployOut(file) : undefined;
  if (confirmed !== undefined) {
    if (!URL.canParse(confirmed) || new URL(confirmed).origin !== confirmed || !confirmed.startsWith("https://")) {
      refuse("provide the exact HTTPS origin, without a path or trailing slash");
    }
    if (url.origin !== confirmed) refuse("confirmed origin mismatch");
  } else {
    if (!out) refuse("custom signing requires DEPLOY_OUT or --confirm-origin");
    if (url.origin !== new URL(out.endpoint).origin) refuse("deployment origin mismatch");
  }
  const result = await runStep("url", {
    ...(out && new URL(out.endpoint).origin === url.origin ? { out } : {}),
    method, url: url.href,
    agent: process.env.DNSID_AGENT_ID,
    keyFile: process.env.DNSID_AGENT_KEY_FILE
  });
  for (const line of result.lines) console.log(line);
  process.exitCode = result.ok ? 0 : 1;
} catch (error) {
  if (error instanceof RequestInputError || error instanceof DeployOutError || error instanceof SignerError) refuse(error.message);
  console.error("request failed");
  process.exitCode = 1;
}
NODE
