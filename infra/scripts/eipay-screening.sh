#!/usr/bin/env bash
# Staff review of sanctions and politically-exposed-person screening in eipay.
# docs/EIPAY_INTEGRATION.md §1.16. Run on the server.
#
#   infra/scripts/eipay-screening.sh list [open|all]
#       accounts whose screening needs a decision (or every account's newest)
#
#   infra/scripts/eipay-screening.sh clear ID "Your Name" "reason"
#       the match is a different person: the account can send again
#       (ID may be just its first 8 characters)
#
#   infra/scripts/eipay-screening.sh block ID "Your Name" "reason"
#       the match is this person: the account stays unable to send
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
    case "$status" in open|all) ;; *) usage ;; esac
    ;;
  clear|block)
    id="${2:-}"; reviewer="${3:-}"; note="${4:-}"
    [ -n "$id" ] && [ -n "$reviewer" ] || usage
    [ -n "$note" ] || { echo "✗ give the reason for the decision; it is the audit record" >&2; exit 1; }
    status=""
    ;;
  *) usage ;;
esac

docker inspect "$CONTAINER" >/dev/null 2>&1 || { echo "✗ $CONTAINER is not running" >&2; exit 1; }

# Values travel as environment variables, never spliced into the script text.
docker exec -i \
  -e SC_CMD="$cmd" -e SC_STATUS="${status:-}" -e SC_ID="${id:-}" \
  -e SC_REVIEWER="${reviewer:-}" -e SC_NOTE="${note:-}" \
  "$CONTAINER" node -e '
const base = "http://127.0.0.1:" + (process.env.PORT || 3000) + "/api/internal/kyc/screening";
const headers = { "x-internal-auth": process.env.INTERNAL_API_KEY || "", "content-type": "application/json" };
const { SC_CMD: cmd, SC_STATUS: status, SC_REVIEWER: reviewer, SC_NOTE: note } = process.env;
let id = (process.env.SC_ID || "").toLowerCase();
(async () => {
  if (cmd !== "list" && id.length < 36) {
    if (!/^[0-9a-f-]{8,}$/.test(id)) { console.error("✗ give the id, or at least its first 8 characters"); process.exit(1); }
    const open = await (await fetch(base + "?status=open", { headers })).json().catch(() => ({}));
    if (!open.success) { console.error("✗ " + (open.error || "could not read the open screenings")); process.exit(1); }
    const hits = open.data.filter((a) => a.id.startsWith(id));
    if (hits.length !== 1) {
      console.error(hits.length ? "✗ " + hits.length + " open screenings start with " + id + "; give more of the id" : "✗ no open screening starts with " + id);
      process.exit(1);
    }
    id = hits[0].id;
    console.log("screening     " + id + " — account " + hits[0].walletAddress);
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
    console.log("✓ " + (json.data.status === "cleared" ? "cleared — the account can send money" : "blocked — the account cannot send money"));
    return;
  }
  if (!json.data.length) { console.log(status === "open" ? "no screenings awaiting a decision" : "no screenings yet"); return; }
  const words = { hold: "HOLD — sanctions match, cannot send until you decide", review: "REVIEW — can send; look when you can", clear: "clear", cleared: "cleared by staff", blocked: "BLOCKED by staff" };
  for (const a of json.data) {
    const h = a.accountHolder || {};
    console.log("");
    console.log("id            " + a.id);
    console.log("state         " + (words[a.status] || a.status) + (a.sandbox ? "   [SANDBOX: invented data]" : ""));
    console.log("account       " + a.walletAddress + (h.tier ? " (tier " + h.tier + ")" : ""));
    if (a.subject === "company") console.log("company       " + (a.subjectName || "?") + " (" + (a.subjectDetail || "?") + ") — tier 4 applicant; the person below applied");
    console.log("our customer  " + (h.verifiedName || "(no name)") + "   born " + (h.dateOfBirth || "?") + "   ID country " + (h.country || "?"));
    console.log("screened      " + a.screenedAt + "   " + (a.matchStatus || "") + (a.riskLevel ? ", risk " + a.riskLevel : ""));
    console.log("matches       sanctions " + a.sanctionsHits + ", politically exposed " + a.pepHits + ", other lists " + a.otherHits);
    for (const m of a.hits) {
      console.log("              • [" + m.kind + "] " + (m.names.join(" / ") || "?") + (m.datesOfBirth.length ? "   born " + m.datesOfBirth.join(", ") : "") + (m.countries.length ? "   " + m.countries.join(",") : "") + (m.strength ? "   (" + m.strength + ")" : ""));
      if (m.positions.length) console.log("                " + m.positions.join("; "));
    }
    if (a.resolvedBy) console.log("decided       " + a.resolvedAt + " by " + a.resolvedBy + " — " + (a.note || ""));
  }
})().catch((e) => { console.error("✗ " + e.message); process.exit(1); });
'
