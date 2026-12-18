#!/usr/bin/env bash
# Staff review of tier 4 (business) applications in eipay.
# docs/EIPAY_INTEGRATION.md §1.9. Run on the server.
#
#   infra/scripts/eipay-business.sh list [pending|approved|rejected]
#       the applications, each with a link to its certificate (valid one hour)
#
#   infra/scripts/eipay-business.sh approve ID "Your Name" ["note"]
#       records the approval and raises the account from tier 3 to tier 4
#       (ID may be just its first 8 characters)
#
#   infra/scripts/eipay-business.sh reject ID "Your Name" "reason"
#       records the refusal; the applicant is shown the reason
#
# The call is made from inside the eipay container, which already holds the
# internal key, so the key is never typed or shown.
set -euo pipefail

CONTAINER="${EIPAY_CONTAINER:-morapay-eipay-1}"
usage() { sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }

cmd="${1:-}"
case "$cmd" in
  list)
    status="${2:-pending}"
    case "$status" in pending|approved|rejected) ;; *) usage ;; esac
    payload=""
    ;;
  approve|reject)
    id="${2:-}"; reviewer="${3:-}"; note="${4:-}"
    [ -n "$id" ] && [ -n "$reviewer" ] || usage
    if [ "$cmd" = reject ] && [ -z "$note" ]; then
      echo "✗ a refusal needs a reason; the applicant is shown it" >&2; exit 1
    fi
    status=""
    ;;
  *) usage ;;
esac

docker inspect "$CONTAINER" >/dev/null 2>&1 || { echo "✗ $CONTAINER is not running" >&2; exit 1; }

# Values travel as environment variables, never spliced into the script text.
docker exec -i \
  -e BV_CMD="$cmd" -e BV_STATUS="${status:-}" -e BV_ID="${id:-}" \
  -e BV_REVIEWER="${reviewer:-}" -e BV_NOTE="${note:-}" \
  "$CONTAINER" node -e '
const base = "http://127.0.0.1:" + (process.env.PORT || 3000) + "/api/internal/kyc/business";
const headers = { "x-internal-auth": process.env.INTERNAL_API_KEY || "", "content-type": "application/json" };
const { BV_CMD: cmd, BV_STATUS: status, BV_REVIEWER: reviewer, BV_NOTE: note } = process.env;
let id = (process.env.BV_ID || "").toLowerCase();
(async () => {
  // The start of an id is enough when it singles out one pending application.
  if (cmd !== "list" && id.length < 36) {
    if (!/^[0-9a-f-]{8,}$/.test(id)) { console.error("✗ give the id, or at least its first 8 characters"); process.exit(1); }
    const pending = await (await fetch(base + "?status=pending", { headers })).json().catch(() => ({}));
    if (!pending.success) { console.error("✗ " + (pending.error || "could not read the pending applications")); process.exit(1); }
    const hits = pending.data.filter((a) => a.id.startsWith(id));
    if (hits.length !== 1) {
      console.error(hits.length ? "✗ " + hits.length + " pending applications start with " + id + "; give more of the id" : "✗ no pending application starts with " + id);
      process.exit(1);
    }
    id = hits[0].id;
    console.log("application   " + id + " — " + hits[0].legalName);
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
    console.log("✓ " + json.data.status + (json.data.tier ? " — account is now tier " + json.data.tier : ""));
    return;
  }
  if (!json.data.length) { console.log("no " + status + " applications"); return; }
  for (const a of json.data) {
    console.log("");
    console.log("id            " + a.id);
    console.log("company       " + a.legalName + " (" + a.country + ")");
    console.log("registration  " + a.registrationNumber);
    console.log("director      " + a.directorName);
    const h = a.accountHolder || {};
    console.log("ID-verified   " + (h.verifiedName || "(no name on record)") + " — " + (h.idType || "?") + " " + (h.idCountry || "") + ", tier " + h.tier);
    console.log("              " + (h.directorIsAccountHolder ? "✓ the director named is the ID-verified account holder" : "✗ the director named is NOT the ID-verified account holder — ask for proof of authority"));
    console.log("account       " + a.walletAddress);
    console.log("submitted     " + a.submittedAt);
    if (a.reviewedBy) console.log("reviewed      " + a.reviewedAt + " by " + a.reviewedBy + (a.reviewNote ? " — " + a.reviewNote : ""));
    const c = a.documentCheck;
    if (c && c.status === "read") {
      console.log("auto-reading  " + (c.flags.length ? c.flags.length + " point(s) to check" : "nothing stood out") + " (advice only; you decide)");
      for (const f of c.flags) console.log("              ✗ " + f);
      for (const m of c.matches) console.log("              ✓ " + m);
    } else if (c && c.status !== "not_configured") {
      console.log("auto-reading  " + (c.flags[0] || "not available"));
    }
    const sc = a.screening;
    if (sc && sc.status) {
      const w = { clear: "✓ company name not on any list", review: "! possible match on a watch list — see eipay-screening.sh list", cleared: "✓ a match was cleared by staff", hold: "✗ SANCTIONS MATCH — decide it with eipay-screening.sh before approving", blocked: "✗ sanctions match confirmed by staff" };
      console.log("screening     " + (w[sc.status] || sc.status));
    } else if (sc && sc.reason) {
      console.log("screening     ✗ " + sc.reason);
    }
    console.log("certificate   " + (a.documentUrl || "(link could not be made)"));
  }
})().catch((e) => { console.error("✗ " + e.message); process.exit(1); });
'
