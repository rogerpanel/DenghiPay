#!/usr/bin/env bash
# Staff review of tier 3 utility bills that the automatic reading flagged.
# docs/EIPAY_INTEGRATION.md §1.14. Run on the server.
#
#   infra/scripts/eipay-address.sh list [open|cleared]
#       the flags, each with a link to the bill (valid one hour)
#
#   infra/scripts/eipay-address.sh clear ID "Your Name" ["note"]
#       the bill is acceptable: removes the flag or the hold
#       (ID may be just its first 8 characters)
#
#   infra/scripts/eipay-address.sh block ID "Your Name" "reason"
#       puts the account on hold now; only "clear" lifts it
#
# The call is made from inside the eipay container, which already holds the
# internal key, so the key is never typed or shown.
set -euo pipefail

CONTAINER="${EIPAY_CONTAINER:-morapay-eipay-1}"
usage() { sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }

cmd="${1:-}"
case "$cmd" in
  list)
    status="${2:-open}"
    case "$status" in open|cleared) ;; *) usage ;; esac
    ;;
  clear|block)
    id="${2:-}"; reviewer="${3:-}"; note="${4:-}"
    [ -n "$id" ] && [ -n "$reviewer" ] || usage
    if [ "$cmd" = block ] && [ -z "$note" ]; then
      echo "✗ a hold needs a reason" >&2; exit 1
    fi
    status=""
    ;;
  *) usage ;;
esac

docker inspect "$CONTAINER" >/dev/null 2>&1 || { echo "✗ $CONTAINER is not running" >&2; exit 1; }

# Values travel as environment variables, never spliced into the script text.
docker exec -i \
  -e AR_CMD="$cmd" -e AR_STATUS="${status:-}" -e AR_ID="${id:-}" \
  -e AR_REVIEWER="${reviewer:-}" -e AR_NOTE="${note:-}" \
  "$CONTAINER" node -e '
const base = "http://127.0.0.1:" + (process.env.PORT || 3000) + "/api/internal/kyc/address-recheck";
const headers = { "x-internal-auth": process.env.INTERNAL_API_KEY || "", "content-type": "application/json" };
const { AR_CMD: cmd, AR_STATUS: status, AR_REVIEWER: reviewer, AR_NOTE: note } = process.env;
let id = (process.env.AR_ID || "").toLowerCase();
(async () => {
  // The start of an id is enough when it singles out one open flag.
  if (cmd !== "list" && id.length < 36) {
    if (!/^[0-9a-f-]{8,}$/.test(id)) { console.error("✗ give the id, or at least its first 8 characters"); process.exit(1); }
    const open = await (await fetch(base + "?status=open", { headers })).json().catch(() => ({}));
    if (!open.success) { console.error("✗ " + (open.error || "could not read the open flags")); process.exit(1); }
    const hits = open.data.filter((a) => a.id.startsWith(id));
    if (hits.length !== 1) {
      console.error(hits.length ? "✗ " + hits.length + " open flags start with " + id + "; give more of the id" : "✗ no open flag starts with " + id);
      process.exit(1);
    }
    id = hits[0].id;
    console.log("flag          " + id + " — account " + hits[0].walletAddress);
  }
  const res = cmd === "list"
    ? await fetch(base + "?status=" + status, { headers })
    : await fetch(base, { method: "POST", headers, body: JSON.stringify({ id, decision: cmd, reviewer, note }) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.success) {
    console.error("✗ " + (json.error || "request failed (" + res.status + ")"));
    process.exit(1);
  }
  if (cmd !== "list") {
    console.log("✓ " + (json.data.status === "cleared" ? "cleared — the account can send money" : "on hold — the account cannot send money"));
    return;
  }
  if (!json.data.length) { console.log("no " + status + " flags"); return; }
  const words = { flagged: "FLAGGED — waiting for the right bill", submitted: "REPLACEMENT RECEIVED — needs your decision", blocked: "ON HOLD — cannot send money", none: "cleared" };
  for (const a of json.data) {
    const h = a.accountHolder || {};
    console.log("");
    console.log("id            " + a.id);
    console.log("state         " + (words[a.state] || a.state));
    console.log("account       " + a.walletAddress + (h.tier ? " (tier " + h.tier + ")" : ""));
    console.log("ID-verified   " + (h.verifiedName || "(no name on record)"));
    console.log("address       " + (h.addressEntered || "(none on record)"));
    console.log("flagged       " + a.createdAt);
    console.log("deadline      " + a.deadline + "   replacement bills sent: " + a.uploads);
    for (const f of a.flags) console.log("              ✗ " + f);
    for (const m of a.matches) console.log("              ✓ " + m);
    if (a.resolvedBy) console.log("decided       " + a.resolvedAt + " by " + a.resolvedBy + (a.note ? " — " + a.note : ""));
    console.log("bill          " + (a.documentUrl || "(link could not be made)"));
  }
})().catch((e) => { console.error("✗ " + e.message); process.exit(1); });
'
