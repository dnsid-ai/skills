#!/usr/bin/env bash
# Verifies an agent's DNSid identity the way the recipe's verifier does, but WITHOUT a trust policy, and prints what you
# need to choose one: its governance ID, its entity-key thumbprint (for an optional pin), its log reference, its DNSSEC
# state and its lifecycle evidence; then its status document and log history, read independently. Needs no deployment
# and changes nothing; it sends nothing to an edge. Use it before deploying (whom to trust) and after a revocation.
#
#   RECIPE_DIR=<clone>/recipes/34-gcp-service-extensions scripts/inspect-identity.sh <agent>
#
# DNSID_TRUSTED_GOVERNANCE   optional: the governance IDs to read the status and history under (default: the agent's
#                            own, which only a verified identity gives: for a revoked or unverifiable agent, set it, or
#                            neither is read). Set but empty or malformed is refused (exit 2), as scripts/deploy.sh does.
#
# Prints, for a healthy agent:
#   DNSid identity <agent>: verified (record signature, entity key, status ACTIVE)
#     governance ID         <gi>
#     entity key thumbprint <43 characters>
#     ...
#   ← <agent>: status document ACTIVE (read at <time>)
#   ← <agent>: log history ACTIVE, 1 event(s) (read at <time>)
#   To trust its organization, in the recipe directory: DNSID_TRUSTED_GOVERNANCE=<gi> scripts/deploy.sh
# For an agent revoked in the Partner Preview Portal, with DNSID_TRUSTED_GOVERNANCE set (exit 1):
#   DNSid identity <agent>: NOT VERIFIED (StatusNotActive: agent is not ACTIVE: REVOKED)
#   ← <agent>: status document REVOKED (read at <time>)
#   ← <agent>: log history not read (the identity could not be resolved to its log: its key set <URL> could not be
#     fetched (HTTPError: unexpected HTTP status 410); the SDK reads the log only for an identity whose keys it has)
# The status line shows the revocation. The log line can't: the portal stops serving a revoked agent's key set, and the
# log is read only once the keys are.
# Exit 0 when the identity verified, 1 when it didn't (the SDK's code and reason are printed), 2 for a missing or
# refused input.
# An inspection, not an authorization: a verified identity is not thereby trusted.
set -euo pipefail
[ $# -eq 1 ] || { echo "usage: RECIPE_DIR=<recipe> $0 <agent domain>" >&2; exit 2; }
recipe="${RECIPE_DIR:-.}"
[ -f "$recipe/scripts/live/status.ts" ] || { echo "RECIPE_DIR is not recipe 34 (no scripts/live/status.ts): set it to the recipe directory" >&2; exit 2; }
# Set but empty or malformed is refused before anything is installed or read, as scripts/deploy.sh refuses it; unset
# reads under the agent's own governance ID.
# shellcheck source=/dev/null
source "$recipe/scripts/lib/common.sh"
if [ -n "${DNSID_TRUSTED_GOVERNANCE+set}" ]; then dg_check_governance "$DNSID_TRUSTED_GOVERNANCE" > /dev/null; fi
cd "$recipe"
# The recipe's pinned dependencies, installed when missing (scripts/test-local.sh removes the ones it installed).
if [ ! -f node_modules/.package-lock.json ]; then
  echo "== installing the recipe's pinned dependencies (npm ci)" >&2
  npm ci --no-audit --no-fund --loglevel=error > /dev/null
fi
exec node --input-type=module -e '
const { inspectIdentity, readLifecycleEvidence } = await import(process.cwd() + "/scripts/live/status.ts");
const [agent, trusted] = process.argv.slice(1);
const row = (label, value) => console.log(`  ${label.padEnd(22)} ${value}`);
const found = await inspectIdentity(agent);
if (found.kind !== "verified") {
  console.log(`DNSid identity ${agent}: NOT VERIFIED (${found.code}: ${found.reason})`);
} else {
  console.log(`DNSid identity ${agent}: verified (record signature, entity key, status ACTIVE)`);
  row("governance ID", found.governanceId);
  row("entity key thumbprint", found.entityKeyThumbprint);
  row("log reference", found.logReference);
  row("DNSSEC", found.dnssecState);
  const l = found.lifecycle;
  row("lifecycle evidence", l.kind === "verified" ? `${l.loggedState}, ${l.completenessMode}, fresh at ${l.freshnessTime} (${l.ageMs} ms old)` : `NOT VERIFIED (${l.code}: ${l.reason})`);
}
const governance = trusted || (found.kind === "verified" ? found.governanceId : "");
if (governance) {
  const { status, log } = await readLifecycleEvidence(agent, governance);
  console.log(status.kind === "state" ? `← ${agent}: status document ${status.state} (read at ${status.at})` : `← ${agent}: status document not read (${status.reason})`);
  console.log(log.kind === "logged"
    ? `← ${agent}: log history ${log.state}${log.reason ? ` (${log.reason})` : ""}${log.since ? ` since ${log.since}` : ""}, ${log.events} event(s) (read at ${log.at})`
    : `← ${agent}: log history not read (${log.reason})`);
} else {
  console.log("(status document and log history not read: set DNSID_TRUSTED_GOVERNANCE to the governance ID to read them under)");
}
if (found.kind === "verified") {
  console.log(`To trust its organization, in the recipe directory: DNSID_TRUSTED_GOVERNANCE=${found.governanceId} scripts/deploy.sh`);
  console.log(`Optional key pin (update it when the entity key rotates), in a --settings file: {"entityKeyPins": {"${found.governanceId}": ["${found.entityKeyThumbprint}"]}}`);
}
process.exitCode = found.kind === "verified" ? 0 : 1;
' "$1" "${DNSID_TRUSTED_GOVERNANCE:-}"
