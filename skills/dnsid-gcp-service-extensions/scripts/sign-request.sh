#!/usr/bin/env bash
# Signs one request as DNSID_AGENT_ID with the private key at DNSID_AGENT_KEY_FILE (the SDK's own RFC 9421 signing,
# covering @method, @authority and @target-uri), sends it, and prints what was sent and what came back; never the key,
# its file's contents or the signature values.
#
#   RECIPE_DIR=<clone>/recipes/34-gcp-service-extensions DEPLOY_OUT=<deploy-out.json> DNSID_AGENT_ID=<agent> \
#     DNSID_AGENT_KEY_FILE=<private key file> scripts/sign-request.sh
#   RECIPE_DIR=… DNSID_AGENT_ID=<agent> DNSID_AGENT_KEY_FILE=<private key file> scripts/sign-request.sh GET|HEAD <https URL>
#
# With no arguments: GET /accounts on the deployment (DEPLOY_OUT, which scripts/deploy.sh writes), over TLS pinned to its
# certificate, checked. It prints, when it works:
#   ✓ as expected: 200 with Demo Bank's data, served for <agent>
# and exits 0; 1 for any other answer (printed).
# With a method and a URL: a signed GET or HEAD to any https URL, your own API's among them. Over TLS pinned to the
# deployment's certificate when DEPLOY_OUT is set and the URL is on its endpoint, the system's trust otherwise. It prints
# the status and the start of the body and judges nothing; exit 0 when an HTTP answer came back, 1 when none did.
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
# The recipe's pinned dependencies, installed when missing (scripts/test-local.sh removes the ones it installed).
if [ ! -f node_modules/.package-lock.json ]; then
  echo "== installing the recipe's pinned dependencies (npm ci)" >&2
  npm ci --no-audit --no-fund --loglevel=error > /dev/null
fi
if [ $# -eq 0 ]; then exec node scripts/live/request.ts signed; fi
[ $# -eq 2 ] || { echo "usage: $0 [GET|HEAD <https URL>]" >&2; exit 2; }
exec node scripts/live/request.ts url "$1" "$2"
