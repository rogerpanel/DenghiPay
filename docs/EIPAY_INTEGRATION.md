# eipay — handover review, server integration and test report

eipay is the Paycrest app the developers delivered under Agreement No. 04
(repository `Dprof-in-tech/eipay`, reviewed at commit `0023755`, 14 Nov 2026).
It is a standalone Next.js application with its own database (hosted
Supabase), wallets (Privy), identity checks (Smile ID, Dojah) and SMS (Twilio,
KudiSMS). It runs on the MoraPay server as **its own service**, sharing nothing
with MoraPay: not the database, not Redis, not the `.env`.

Status: **integration testing, testers only.** The app holds live provider keys
— Paycrest has no sandbox — so the public address asks for the testers' login
until the go-live checklist in §6 is signed.

Related: `docs/PAYCREST_ADAPTER.md` (MoraPay's own Paycrest adapter, which
stays the route for MoraPay corridors), `infra/scripts/server-deploy.sh`,
`infra/scripts/eipay-check.sh`.

---

## 1. Handover review against Annex 1

Reviewed 18 Nov 2026 by reading the repository; nothing in it was run except
its own build and test suite.

| Annex 1 item                      | Result                                    | Evidence                                                                                                                                                                                             |
| --------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Complete source in a repository   | **Yes**                                   | `Dprof-in-tech/eipay`, 410 tracked files, migrations in `supabase/migrations`.                                                                                                                       |
| Builds from its own instructions  | **Yes**                                   | `pnpm install --frozen-lockfile && pnpm build` succeeds with placeholder configuration (the same values its CI uses).                                                                                |
| Tests                             | **Yes**                                   | `pnpm test`: 41 suites, 433 tests, all passing.                                                                                                                                                      |
| Deployment guide                  | **Yes**, with one gap                     | `docs/deployment-guide.md` (systemd/PM2/nginx). Its Docker option needs `output: "standalone"`, which the code does not set; we use our own Dockerfile and `next start`, so their code is unchanged. |
| No secrets in the repository      | **Yes** in git; **No** in the handover    | Git tracks only `.env.example`. The Drive zip, however, carried the live `.env`, including wallet private keys. See §2.                                                                              |
| Component and licence list        | **Missing**                               | Not in `docs/`. Needed, together with the upstream licence (§1.2).                                                                                                                                   |
| Settlement statement (Clause 3.3) | **Present, but contradicted by the code** | `docs/settlement-statement.md`. See §1.1.                                                                                                                                                            |
| Integration map (Clause 3.5)      | **Yes**                                   | `docs/runbook-and-rebranding.md` Part 3.                                                                                                                                                             |

### 1.1 The settlement statement does not match the code

The statement declares that the Company holds no keys and no customer value at
any moment, and that sanctions screening is integrated. The code shows:

1. **Company-held private keys.** `SPONSOR_EVM_WALLET_PRIVATE_KEY` (gas
   sponsorship and the nTZS relayer, `app/lib/bundler/chains.ts`),
   `CASHBACK_WALLET_PRIVATE_KEY` (referral rewards, `app/api/referral/claim`)
   and a `PRIVATE_KEY` fallback. These are Company hot wallets.
2. **Customer value through a Company wallet.** `docs/ntzs-integration.md` §5:
   with `NTZS_JIT_ENABLED`, the user's USDC goes to the "eipay relayer / smart
   wallet", is swapped to nTZS on Uniswap, and is sent to the nTZS treasury. For
   that interval a Company-controlled key controls customer value.
3. **Server-side signing authority.** `app/lib/privy.ts` installs
   `PRIVY_WALLET_AUTH_PRIVATE_KEY` as a Privy authorisation key, which lets the
   server sign for wallets that delegate to it. The statement says this is
   "cryptographically impossible".
4. **No sanctions screening.** Statement §5 says screening is integrated. No
   call to a screening or watch-list service exists in the code; the word
   appears only in the Terms and Privacy pages. Smile ID and Dojah verify
   identity; they are not run as sanctions screening here.

Either the statement is corrected to describe these, or the code is changed to
match it. Counsel's view on custody needs the corrected version.

### 1.2 Other findings

- **Operator named in the legal pages is COGEL SARL** (71 mentions in
  `app/components/TermsOfService.tsx`, also the Privacy Policy, French versions
  included). The developers have since said (18 Nov) that COGEL SARL, a company
  in the DR Congo under the Clients' ownership, is the entity Paycrest verified
  (see §1.3), and that the legal pages are optional extras. The pages, the
  Paycrest verification and every service account must name the same operating
  entity. **Decided 24 Nov:** COGEL SARL is the legal operator in the
  service accounts and verifications; "Expat Groupe" may be the brand. The
  legal pages must then say so ("Expat Groupe is a trading name of COGEL
  SARL"), so a customer can tell which company they contract with.
- **Licence.** `LICENSE` says "proprietary, copyright eipay", while the Terms
  say eipay "was developed using an open-source codebase", and the README's
  wording and contribution links (Paycrest's contribution guide and developer
  Telegram) point to Paycrest's open-source _Noblocks_ app. The developers must name the
  upstream project and its licence, and confirm they can assign what the
  Agreement says the Company buys.
- **nTZS webhook fails open.** `app/api/webhooks/ntzs/route.ts` skips the
  signature check when `NTZS_WEBHOOK_SECRET` is unset; on the server it
  answered 200 to an unsigned empty call (24 Nov). The deploy script refuses
  nTZS without its secret, and the route stays behind the testers' gate.
- **KYC limits in `.env.example`** are test values: USD 10 a month with no KYC
  (tier 0), and USD 0.5 / 1 / 2 for tiers 1–3. Production values come from
  counsel.
- **Personal data abroad.** KYC documents and profiles live in hosted
  Supabase; Sentry and Brevo also receive data. The Supabase region and the
  processing agreements are needed for Nigeria's NDPA 2023 and Kenya's DPA 2019.
- **Russian-language users.** The app switches to Russian for Moscow-timezone
  browsers. Paying with digital currency is restricted in Russia (259-FZ);
  counsel should say whether Russian residents may use it.
- **Guest refunds go to a hard-coded address.** A failed guest order is
  refunded to `NEXT_PUBLIC_GUEST_REFUND_ADDRESS`, and when that is unset to
  `0x2B4f…d3be`, written into `app/pages/TransactionPreview.tsx` and
  `app/api/v1/payment-orders/route.ts`. The developers state (18 Nov) that it
  is a developer's personal wallet and that no refund has been sent to it. The
  deploy script refuses to run without the Company's own address. A customer's
  refund landing in a Company wallet is also custody (§1.1).
- **One RPC key for browser and server.** `NEXT_PUBLIC_ALCHEMY_API_KEY` ships in
  the browser bundle and is also what the server's sponsored-transaction route
  uses. Restricting it to the eipay domain at Alchemy, as a browser key should
  be, makes the server's calls fail ("Unspecified origin not on whitelist", the
  first transfer, 24 Nov), so it has to stay unrestricted. A separate
  server-only key would let the public one be locked to the domain. On the
  free plan without a card the exposure is quota, not money.
- **A new user's first transfer always fails: gas limit too low.** For a wallet
  not yet linked to the delegation contract, `app/lib/bundler/executeSponsored.ts`
  sends one EIP-7702 transaction that both links the wallet and runs the
  transfer, with a fixed `RE_DELEGATE_GAS` of 120,000. The authorization,
  signature check and calldata leave too little for the batch: on the server's
  first transfer (Polygon, 24 Nov, tx `0xdcc6a165…a521bffe`) the USDT `approve`
  ran out of gas with 23,046 forwarded and the batch reverted ("Call
  reverted"), before Paycrest's `createOrder` was reached. The authorization
  itself persisted, so the second attempt takes the already-linked path, whose
  limit is 500,000. Each new user thus pays (in sponsor gas) for a failed
  first try and sees an error. Fix: use the same limit as the execute path, or
  estimate it. **Applied in our build** (`infra/eipay-patches/apply.mjs`, run
  by the image build on top of their unmodified checkout) and reported to the
  developers; the patch reports "already fixed" once their repository has it.
- **Cross-border remit (fiat → fiat) is routed through Base, hard-coded.** The
  "Cross-Border Transfer" flow (e.g. NGN → UGX) buys USDC with the sender's
  fiat (leg 1) and sells it into the destination currency (leg 2), always on
  Base (`app/pages/TransactionPreview.tsx`, six places, and the
  `intermediateNetwork: "base"` type in `app/lib/chained-remittance.ts`). In
  October Paycrest had payout providers on Base for NGN only. On 24 Nov
  (`infra/scripts/eipay-routes.sh`, 5-unit quotes) Base quoted USDC payouts
  for all four currencies and USDC purchases with NGN and TZS only; Polygon
  quoted no NGN purchase at all. So NGN → UGX on Base is possible today, and
  Base happens to be the only network that can carry an NGN-sourced remit,
  but routes change: a corridor whose leg disappears from Base fails with no
  fallback. No network today buys USDC with KES or UGX, so remits _from_
  Kenya or Uganda cannot work on any of them. The first NGN → UGX test
  (24 Nov) failed before any naira was taken; with the route available, the
  missing identity data below is the likely cause.
- **A remit also needs identity verification.** Leg 1 sends the sender's full
  name and ID document (from Smile ID) to Paycrest, which rejects an on-ramp
  without them; with Smile ID unconfigured, no remit can complete.
- **Remits out of Nigeria are a regulatory question before they are a
  technical one.** Collecting naira and paying it out in another country is
  an outbound remittance under the CBN's foreign-exchange rules, whatever the
  rail in between. Like MoraPay's own corridors (`LIVE_CORRIDOR_AUTHORISATIONS`),
  each remit corridor should open to customers only with the authorisation it
  rests on and counsel's written view; testers may verify the mechanics.
- **Receipts advertise the developers' site.** The PDF receipt
  (`app/components/PDFReceipt.tsx`) prints "eipay.app" and a fixed QR image
  (`public/images/eipay-qr-code.png`) inviting the customer to "make more
  transactions on eipay"; the site is the developers' own deployment, not
  this one. A rebranding item, missing from their rebranding guide.
- **UGX amounts carry two decimals.** The Uganda receipt reads UGX 2,136.96,
  as Paycrest's currency list said (2 decimals; the ISO standard and mobile
  money use 0). MTN's SMS to the recipient read UGX 2,137, so the provider
  rounded up. Ask Paycrest to confirm the rule in writing, as asked earlier.
- **eipay offers a Tanzanian wallet no provider serves.** Vodacom M-Pesa
  appears in the Tanzania list (it comes from Paycrest's institutions), but two
  orders to it on 28 Nov were taken by no provider and refunded after about
  190 s each, while the same amount to Tigo Pesa paid out in 25 s. Customers
  would see a failure and wait three minutes for their money. Ask Paycrest
  whether Vodacom M-Pesa is served; until it is, hide it.
- **KYC limits fall as verification rises.** The code defaults
  (`app/lib/kyc-tier-limits.ts`) give USD 10 a month with no verification and
  USD 0.50, 1 and 2 for tiers 1–3, so verifying a phone number lowers a user's
  limit twentyfold. They apply whenever the `NEXT_PUBLIC_KYC_TIER_*` values are
  missing at build time.
- **Balances on Lisk** are read through Lisk's public RPC, which often fails;
  the wallet then warns that its total may be too low. Cosmetic.
- **Amounts as JavaScript numbers.** Fine inside eipay, but none of that code
  can be lifted into MoraPay's adapters (CLAUDE.md rule 12).
- `rogerpanel/eipay-client` and `rogerpanel/eipay-api` (Vite, NestJS,
  Firebase) are a different, earlier codebase, not this handover.
- **CI is red on `main`, but not because of the code.** The `migrate` job runs
  `supabase db push` with no database address configured; the build and test
  jobs pass. Database migrations are therefore not applied automatically.

### 1.3 Accounts, and the Paycrest Sender Business Agreement

The developers' own service accounts (Privy, Supabase, Alchemy, KudiSMS,
Smile ID, Dojah, Vercel) belong to an entity of theirs and are not handed
over; the Company opens its own, set up from the handover documents (the
developers declined a joint setup session, 18 Nov). Setting eipay up from those
documents alone is itself the Annex 1 "deploys from its docs" test; gaps found
on the way go in the report.

Gaps found so far in `docs/deployment-guide.md` §9 (the background
reconciler), each of which would leave it silently doing nothing:

- It says the cron job comes from `20261014000000_catch_up_schema.sql`; neither
  migration creates one. It has to be scheduled by hand, after enabling the
  `pg_cron` and `pg_net` extensions.
- Its `cron.schedule` example sends no `x-reconcile-secret` header, and the
  function answers 401 to any call without it
  (`supabase/functions/reconcile-pending-orders/index.ts`).
- The function also needs the `RECONCILE_CRON_SECRET` and `AGGREGATOR_URL`
  secrets (it throws without the latter); only `PAYCREST_SENDER_KEY` is
  documented. `supabase/config.toml` is the only place the secret is mentioned.
- Privy's dashboard settings (login methods, allowed domains) are not listed;
  the code fixes only the embedded EVM wallet and the chains.

The Paycrest account was handed over. It is verified (KYB) under COGEL SARL
with the developers' help, and its login email is a third party's, which could
not yet be removed from the team. Paycrest's standard **Sender Business
Agreement** applies, generated automatically when the KYB was approved. It is
not the separately negotiated, signed agreement Agreement No. 04 anticipates:
it names no parties, carries no signature and is accepted by use. What it puts
on the Sender Business, that is COGEL SARL:

| Clause          | Effect                                                                                                                                                            |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.2–3.3, 8.2(b) | Everything given in the KYB must be true and complete, nothing material withheld, and updated promptly when it changes; otherwise Paycrest may terminate at once. |
| 4.1             | **Sole** responsibility for KYC/AML/CFT on every end user, transaction monitoring, licences in every country served, and sanctions compliance.                    |
| 5.1–5.2         | Unlimited liability and indemnity for end users' transactions, including anything done on the account before the agreement's effective date.                      |
| 6               | Paycrest's liability capped at USD 100.                                                                                                                           |
| 7               | Paycrest may ask for the AML/KYC policies and evidence of compliance.                                                                                             |
| 9               | Delaware law, binding arbitration.                                                                                                                                |

Consequences for this integration:

- **Sanctions screening and transaction monitoring are contractual
  obligations**, not only MoraPay guardrails. eipay has neither (§1.1).
- **The KYB file must describe the business as it will actually run:** the
  operating entity, every beneficial owner with their real address, the people
  operating the account, the countries served, and the login email. A change of
  owner, operator or contact is an update owed to Paycrest under 3.2(c).
- **Who the recipient sees as the payer depends on the provider, not on us.**
  The first naira payout (24 Nov) arrived as "Cogel Sarl" via Nombank MFB:
  that provider passed the Sender Business's name. The Ugandan payout arrived
  by SMS as "VERTECH BUSINESS SOLUTIONS LIMITED", the provider's own MTN
  disbursement account, with an empty "Reason". The Tanzanian payout arrived via SasaPay as "QUICKNODE TECHNOLOGIES LTD", and the description typed in eipay ("Transfer Test") was not carried. eipay cannot set either; ask
  Paycrest whether providers can carry the sender's brand or a reference in
  the narration, per corridor.
- **Anything already run through this account is COGEL SARL's liability**
  (5.1). The Order History tab shows whether the developers' public copy used
  it; if it did, that copy must stop using it now, independently of payment.

### 1.4 Smile ID (KYC tier 2): what their code did, and what our build changes

Found 4 Dec 2026 by reading eipay at `0023755` and the Smile ID server library
it uses (`smile-identity-core` 3.1.0). **Nothing here has been run against
Smile ID yet**: the Company's Smile ID onboarding is not finished, and the
changes are tested only with Smile ID replaced by a stub
(`infra/eipay-patches/test.sh`). The sandbox run in §5.2, rows 11–15, is what
proves them.

| Their code                                                                                                                                                                                                               | Consequence                                                                                                                       | Our build (`infra/eipay-patches/apply.mjs`)                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BVN and NIN go to Enhanced KYC, a lookup of the number. The selfie the user takes is not sent.                                                                                                                           | Anyone who knows a BVN or NIN passes tier 2 as its holder.                                                                        | BVN and NIN go to Biometric KYC with the number entered: the selfie is compared with the ID authority's photo, and the user passes only if the job succeeded **and** the authority confirmed the number. |
| Passports, ID cards and every other document go to Biometric KYC without a number, although their own catalogue (`id_types.json`) marks all of them "doc_verification". Only driving licences use Document Verification. | For Kenya, Tanzania and Uganda, where only documents are offered, the product asked for does not match the document photographed. | Every document goes to Document Verification.                                                                                                                                                            |
| The name, date of birth and ID number are read one level too high in Smile ID's reply.                                                                                                                                   | They are not saved. The remit then has no sender name or ID document for Paycrest, which refuses the order (§1.2).                | Read from the job result (`FullName`, `IDNumber`, `DOB`) and saved; a date that is not `YYYY-MM-DD` is left empty rather than failing the save.                                                          |
| A job Smile ID has not finished within about 80 seconds is answered as "verification failed".                                                                                                                            | The user loses one of three tries and is told they failed, while the callback may pass them minutes later.                        | Answered as "pending", which their own screen already handles by waiting. The callback finishes the job, saves the ID number and returns the tries.                                                      |
| The callback passes a user whose number is "Verified" even when the job itself failed.                                                                                                                                   | A failed face comparison could still be promoted.                                                                                 | The callback uses the same rule as the submission.                                                                                                                                                       |

What this needs from the Smile ID account: **Biometric KYC** for Nigeria (BVN,
NIN) and **Document Verification** for Nigeria, Kenya, Tanzania and Uganda,
enabled in the sandbox and later in production. If a product is missing the
check fails closed (the user is refused), it does not fall back to the weaker
one. Enhanced KYC is no longer used.

Still open after these changes:

- **Paycrest takes four document types** (passport, national ID, driving
  licence, BVN). A user verified with a voter's card, resident permit or alien
  card reaches tier 2 but cannot send a remit. Hide those types or ask Paycrest.
- **Document Verification may return no ID number** for some documents; the
  user is then verified but the remit has no document to give Paycrest, and the
  one-document-one-account rule has nothing to compare. Check per country in
  the sandbox.
- **The sandbox verifies nobody.** With `SMILE_IDENTITY_SERVER=0` a tester
  reaches tier 2 without a real check, on a site holding live Paycrest keys.
  Keep the tier-2 limit small until production keys are in.
- These five findings go to the developers with the others; each patch reports
  "already fixed" once their repository has the change.

**Smile ID's answers, 8 Dec 2026** (support ticket, and their documentation as
read that day):

- **eipay is built on Smile ID's legacy (V2) API** (`smile-identity-core` and
  the v11 camera component). Smile ID recommends V3 for a new integration, and
  its published documentation now describes V3 only. V3 is not a drop-in
  change: the browser sends the job itself, Smile ID creates the job id, names
  are collected as "user details", and the result arrives only by webhook. That
  is a rewrite of eipay's KYC screens and both routes, for the developers.
- **The sandbox's test identities are a V3 feature.** A result (clear, block,
  attention, error) is chosen by the last name, given names and email in the
  request, which eipay's V2 requests do not carry. How the legacy sandbox
  answers eipay's requests is therefore not documented anywhere we can read;
  the first sandbox BVN (`00000000000`, the sample number for the format) will
  show it. If it is refused, the question for Smile ID is whether the V2
  sandbox is still served, before any further work on this code.
- **No test identity leaves a job pending**, so §5.2 row 14 cannot be shown in
  the sandbox; it rests on the stubbed test.
- **NIN is `NIN_V2`**, not `NIN_SLIP`: our build sends it so.
- **Nigeria's Document Verification is passports, voter's cards and driving
  licences only**: our build removes the other four Nigerian documents from
  the list offered. Kenya, Tanzania and Uganda are as eipay lists them.
- **Production is live on the account, but BVN and NIN are not enabled** there
  yet; they must be asked for. Each production job is charged to the wallet.

**Smile ID's second answer, 8 Dec**, and its legacy documentation
(`legacy-docs.usesmileid.com`), read the same day:

- The V2 sandbox is served, and there is no date for ending V2 in production.
- The sandbox outcome is chosen by `sandbox_result` in the request's partner
  parameters: `"0"` approved, `"1"` rejected, `"2"` provisional. eipay passed
  the browser's partner parameters straight through, so a user could add it
  themselves. Our build drops it from the browser's request and sends the
  value of `SMILE_ID_SANDBOX_RESULT` from `eipay.env`, in sandbox mode only;
  the deploy script refuses the setting next to production mode.
- The documented job results match what our changes read: the verdict and
  `Actions` under `result`; for a document, `FullName`, `IDNumber` and `DOB`
  (as `YYYY-MM-DD`, or "Not Available"); for Biometric KYC,
  `Verify_ID_Number: "Verified"`. The Biometric KYC examples show no name or
  number in the result, so for BVN and NIN the profile keeps the number the
  user entered and the name given at the phone step.
- BVN and NIN in production: requested, with Smile ID's team.

### 1.5 The privacy notice Smile ID links to

Smile ID's portal asks for a "Data Privacy Policy URL" and shows it on the
consent screen before the camera opens. eipay's own pages cannot serve:

- `/privacy-policy` and `/kyc-policy` are behind the testers' gate, and need
  the whole application bundle to display.
- `/kyc-policy` is not the Company's text: it says Paycrest Inc. operates and
  owns eipay and gives `legal@paycrest.io` as the contact. It must be replaced
  or removed before go-live.
- `/privacy-policy` names COGEL SARL but gives `contact@eipay.com`, a domain
  the Company does not hold (its domain is `eipay.money`). Our build
  replaces it with `contact@eipay.money` in the English and French pages; that
  mailbox must exist before the gate comes off.

So the address given to Smile ID is **`https://eipay.money/privacy`**: one
static page (`infra/caddy/eipay-privacy.html`), served by Caddy outside the
gate, with no script and nothing of the application behind it. It covers
identity verification only and says what the code does with the data: what is
collected, that Smile ID, Dojah, Paycrest and its payment providers receive
it, that the photographs are not kept on our side, and the rights and
regulators for the four countries.

The page prints the operator's registered address and a contact mailbox. Both
come from `eipay.env` (`OPERATOR_ADDRESS`, `PRIVACY_CONTACT_EMAIL`); without
them the deploy script does not publish it and `/privacy` answers 404.

**Counsel has not reviewed the text.** Three things in it are theirs to
settle: the retention period (the page says "the period the law requires"),
the lawful basis per country, and whether "Expat Groupe" must appear as a
trading name (§1.2). The mailbox must exist and be read: a request under
Nigeria's NDPA or Kenya's DPA has a deadline.

### 1.6 Phone codes (KYC tier 1): KudiSMS and Twilio

Their code sends the code to Nigerian (+234) numbers through KudiSMS and to
every other country through Twilio Verify. KudiSMS (14 Dec) issues its OTP app
name code and template code only after a **corporate** sender ID is submitted,
which needs a signed letter to each of MTN, Glo, Airtel and 9mobile and a
Nigerian CAC certificate; COGEL SARL is registered in DR Congo, so approval is
slow and not certain. A promotional or international sender ID does not unlock
OTP.

Our build therefore sends Nigerian numbers through Twilio Verify until
`KUDISMS_API_KEY`, `KUDISMS_APP_NAME_CODE` and `KUDISMS_TEMPLATE_CODE` are all
set (`infra/eipay-patches/apply.mjs`, tested by `phone.test.ts`). Once they
are, +234 numbers move to KudiSMS with no further change. Twilio must allow
SMS to Nigeria (Console → Messaging → Settings → Geo permissions).

**The database is missing a column the phone step writes (found 14 Dec).**
`send-otp` and `verify-otp` read and write
`user_kyc_profiles.pending_phone_number`, but neither migration in the handover
(`supabase/migrations/`) creates it, and the live database did not have it
(Postgres 42703). Without it a code would be sent and then fail to save, so no
phone could be verified whichever SMS service sent it. Added by hand in the
Supabase SQL editor:

```sql
alter table public.user_kyc_profiles
  add column if not exists pending_phone_number text null;
```

The developers should ship this as a migration; other columns may be missing in
the same way and the live schema has not yet been compared with the code.

### 1.7 Tier 3 (proof of address, Dojah): review of their code, 14 Dec

Read, not yet run: no Dojah keys are on the server. `app/api/kyc/tier3-verify/route.ts`
and `app/lib/dojah.ts` at eipay `0023755`.

What it does: accepts one utility-bill image (JPEG, PNG or WebP, 5 MB) and a
typed address from a tier-2 account, stores the image in the private Supabase
bucket `kyc-documents`, hands Dojah a link valid for one hour, and promotes
the account to tier 3 if Dojah's reply has `entity.result.status == "success"`.

| #   | Finding                                                                                                                                                                                                                                                                                    | Weight      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| 1   | **The verdict is Dojah's status alone.** The name on the bill is never compared with the name verified at tier 2, `metadata.is_recent` is ignored, and nothing checks that the address Dojah read matches the one typed. Whether "success" already implies those has to be asked of Dojah. | Blocking    |
| 2   | Dojah's own error text, and "Dojah is not configured: DOJAH_APP_ID…", are returned to the user's screen (the same fault as the Twilio message in §1.6).                                                                                                                                    | Fix in ours |
| 3   | A Dojah outage or timeout uses up one of the account's five tries and does not give it back; tier 2's route does.                                                                                                                                                                          | Fix in ours |
| 4   | Depends on the `kyc-documents` bucket. Both migrations create it, but the live database was already missing a column they do not (§1.6), so the bucket must be checked in Supabase → Storage.                                                                                              | Check       |
| 5   | Approved bills are kept in the bucket with no retention period. The privacy notice names Dojah but gives no period for the bill.                                                                                                                                                           | Counsel     |
| 6   | The file type is taken from what the browser declares; the bytes are not inspected.                                                                                                                                                                                                        | Minor       |
| 7   | Dojah is a Nigerian provider. Whether utility-bill analysis covers Kenya, Uganda and Tanzania is not known.                                                                                                                                                                                | Ask Dojah   |

Findings 2 and 3 are fixed in our build (`apply.mjs`, tested by
`tier3.test.ts`): storage faults and Dojah being unreachable now show a plain
sentence and give the try back.

Tier 3 should not be offered to testers as a real control until finding 1 is
answered. Limits are per identity, per calendar month (UTC), from
`NEXT_PUBLIC_KYC_TIER_{0..3}_MONTHLY` in `eipay.env`; tier 3 also accepts
`unlimited`. There is no hourly or daily limit and no business-account flow in
their code.

### 1.8 Cross-border transfer quoted about 800 times too much (15 Dec)

A tier-2 tester entered ₦3,000 to a Tigo Pesa number. The review screen showed
"Recipient receives TSh4,520,250" at "1 NGN ~ 1,506.75 TZS"; the true figure
is about TSh 5,500. Paycrest answered "no provider available for USDC to TZS
conversion with amount 100 on base", so nothing was sent.

Cause, in `app/pages/TransactionForm.tsx`: the cross-border rate is leg 2 ÷
leg 1 (`useUnifiedRate`). When either leg has no provider that rate is 0, and
the form then used the ordinary quote in its place, which is naira per USDC,
so naira were multiplied by a naira-per-dollar figure and labelled shillings.
Our build removes the fallback for cross-border transfers: with no rate
nothing is computed and Send stays off. Type-checked and linted; not exercised
in a browser.

Second cause, the one that closed the route: the rate for both legs was always
asked for **100 USDC** whatever the amount typed (`useUnifiedRate.ts`). On 15
Dec `infra/scripts/eipay-routes.sh` (5-unit quotes) showed Base selling USDC
for TZS and buying it with NGN, so the route was open for ₦3,000 (about 2
USDC) and only the 100-unit question was refused. Our build now takes a
5-unit quote to learn the price of a dollar, works out how many USDC the typed
amount is, and prices both legs at that (`remit-rate.test.tsx`).

The same 100-unit question is asked again when the user presses Confirm
(`app/pages/TransactionPreview.tsx`), which is why the first retry showed the
right amount (₦3,000 → TSh 5,394) and still failed. Patched the same way;
type-checked and linted only, as that page has no test.

The fault behind "Failed to validate payload", read from the server log on
15 Dec: **Paycrest accepts naira only from a sender whose `idDocument` is a BVN
or an NIN (11 digits).** A Nigerian verified by passport reaches tier 2 but
cannot send naira. Until Smile ID enables BVN and NIN for the partner account,
no naira transfer can be tested. The screen now says so in plain words.

The sandbox also explains two refusals met at Confirm:

- **422 from eiPay's own order route.** Smile ID's sandbox answers every job
  with a test persona ("JOE LEO DOE"), and the code saved that name over the
  user's own. The order route then refused the refund account, whose bank name
  did not match. In sandbox mode (`SMILE_IDENTITY_SERVER=0`) the patch no
  longer overwrites the name; production still saves the name the authority
  returns.
- **"Failed to validate payload" from Paycrest.** The screen showed only that
  sentence. It now appends the fields Paycrest names (`data: [{ field,
message }]`), so the fault can be read off the screen.

### 1.9 Tier 4 (business), 15 Dec

Decided by the company on 15 Dec: personal accounts stop at tier 3 with a
monthly cap, and larger amounts require a verified business on a new tier 4,
capped at $500,000 a month. Never unlimited.

**Limit.** `NEXT_PUBLIC_KYC_TIER_4_MONTHLY` sets the cap. It takes a number
only. If it is missing, tier 4 gives no more than tier 3's built-in default,
so a forgotten setting can never open a large limit.

**One-time database step.** Run
`infra/eipay-patches/sql/business_verifications.sql` in the Supabase SQL
editor. It creates the table of applications; only the server can read it.

**The applicant.** A tier 3 account sees "Verify your business" in its
profile. The form asks for the registered company name, registration number,
country, a director's full name, and the registration certificate (PDF, JPEG,
PNG or WebP, up to 5 MB; the file is judged by its contents). The application
is saved as pending. Nothing in the app raises the tier. One application can be
open at a time, five in total per account.

**Staff.** On the server:

```bash
infra/scripts/eipay-business.sh list
infra/scripts/eipay-business.sh approve ID "Your Name" "what you checked"
infra/scripts/eipay-business.sh reject ID "Your Name" "reason shown to the applicant"
```

`list` prints each application with a link to its certificate that works for
one hour. Approval raises the account from tier 3 to tier 4 and records who
approved and when; a decision cannot be made twice. `list` also shows who
verified the account by ID and live selfie at tier 2, and whether the director
named is that person. That tier 2 record (kept by Smile ID with the images) is
the director's identity evidence for an audit; if the director named is someone
else, ask for proof of authority before approving. Before approving, check
the certificate against the country's company registry by hand, and that the
director named is the person whose ID verified the account.

The code is our own, added beside the developers' (`infra/eipay-patches/files`)
and tested by `business.test.ts`.

**Not built yet**

| Part                                                              | Waits on                                   |
| ----------------------------------------------------------------- | ------------------------------------------ |
| Registry check of the company (Smile ID or Dojah business lookup) | Their answer on which countries they cover |
| Orders sent to Paycrest as a company, not a person                | Paycrest's answer (email of 15 Dec)        |
| Sanctions screening of sender and recipient                       | Choice of screening provider               |
| A staff screen in place of the server command                     | Nothing; when volume justifies it          |

Until Paycrest answers, a tier 4 account's orders still describe the sender as
the person who verified the account. Project rule G2/D4 (personal remittances
only at launch) has to be changed by the company before tier 4 is offered to
anyone outside testing.

### 1.10 Company logo (15 Dec)

The company's eiPay logo replaces the developers' mark in the header and
footer of every page, the sign-in window, the browser tab icon and the
installed-app icons. The images are in `infra/eipay-patches/files/public/brand`
(mark and horizontal lockup on a transparent background, made from the artwork
the company supplied) and `infra/eipay-patches/replace` (icons). Link previews
(Open Graph) still point at the developers' own domain and are unchanged.

### 1.11 The company's fee on wallet payouts (15 Dec)

Their code sent every wallet payout (stablecoin to bank or mobile money) to
the gateway contract with a sender fee of zero and no recipient, so the company
earned nothing on it. The fee now comes from two settings:

```
NEXT_PUBLIC_PAYOUT_FEE_PERCENT=1.125
NEXT_PUBLIC_PAYOUT_FEE_RECIPIENT=0x…   (the company wallet)
```

The fee is added on top of the amount: the recipient still receives what was
quoted, and the sender's wallet is debited the amount plus the fee. The review
screen shows "Fee" and "Total", and both balance checks count the fee. With
either setting missing or malformed, or a percent above 5, no fee is charged.

The rate decided on 15 Dec is 150 % of what Paycrest charges. Paycrest's
proportional charge on sender orders is 0.75 % by the developers' own figure
(`DEFAULT_SENDER_FEE_RATE`), which gives 1.125 %. That 0.75 % has not been
confirmed with Paycrest; the question is in the email of 15 Dec. Change the
setting when they answer.

Not covered: payouts from a Tron wallet and payouts by a visitor who is not
signed in take other paths and carry no company fee. Naira and shilling orders
and cross-border transfers are charged through the sender fee configured on
the Paycrest dashboard, not through this setting.

### 1.12 Several bank accounts per user (15 Dec)

Their database allowed one bank account per user and currency. A user can now
save up to five per currency, one of which is the default that orders use. On
the review screen the other saved accounts are listed under the one in use,
each with "Use this" and "Remove", and "+ Add another account".

**One-time database step, just before deploying:** run
`infra/eipay-patches/sql/refund_accounts_multiple.sql` in the Supabase SQL
editor.

Every account still has to carry the name on the verified identity, checked
when it is saved and again when an order is created. A user can only switch to
or remove their own accounts. Tested by `refund-accounts.test.ts`.

### 1.13 Automatic reading of Tier 4 certificates (15 Dec)

When staff list pending business applications, each certificate is read once by
Claude (Anthropic's API) and compared with the form. The reviewer sees which
points agree and which to check: company name, registration number, country,
whether the director on the form is named on the document, whether the document
is a registration certificate at all, and any visible sign of editing.

- **It advises; a person decides.** Nothing is approved or refused by the
  reader, and `approve` / `reject` work exactly as before, with or without it.
- The model only reports what is printed. The comparison with the form is done
  in our own code (`files/app/lib/document-check.ts`), and the form's values are
  never sent to the model. Text inside a document that tries to instruct the
  reader is treated as a sign of alteration.
- Off unless `ANTHROPIC_API_KEY` is in `eipay.env`. `DOCUMENT_CHECK_MODEL`
  changes the model (default `claude-opus-5-5`). If the reader fails or declines,
  the list says so and the reviewer reads the document by hand.
- The result is kept in `business_verifications.document_check` (run the last
  statement of `sql/business_verifications.sql` once). Without the column the
  reader still works but reads again on every listing.
- The image build adds two packages for it (`@anthropic-ai/sdk`, `zod`), pinned
  in `infra/docker/eipay.Dockerfile`.
- **Privacy:** certificates leave our systems to be read. Name Anthropic as a
  processor in the privacy notice before switching this on for real users.
- Tried only against a stand-in for the API (tests in
  `document-check.test.ts`); not yet run against a real certificate.

### 1.14 Tier 3: a doubted utility bill is flagged, with a deadline (16 Dec)

Company decision (16 Dec): a bill the automatic reading doubts does **not** stop
the Tier 3 upgrade. The account is flagged for staff, the user is asked for the
right bill within a set time, and if it does not arrive the account is put on
hold.

1. Dojah approves the bill and the account becomes Tier 3, as before.
2. In the background the bill is read by Claude and compared with the account:
   is it a utility bill, is it legible, is the name the ID-verified name, is the
   address the one entered, is it from the right country, is it dated within
   the last three months, are there signs of editing.
3. If any point fails, a row is opened in `address_rechecks` with a deadline
   `ADDRESS_RECHECK_HOURS` ahead (24 if unset).
4. The user sees a notice on every page listing the points and the time left,
   with an upload box. A replacement that reads clean clears the flag at once.
   One that is still wrong leaves the flag and the deadline unchanged (five
   replacements at most). One the reader cannot judge passes to staff, with no
   hold while it waits.
5. When the deadline passes, the account is **on hold**: it can sign in and
   upload a bill, but new orders and wallet payouts are refused
   (`/api/v1/payment-orders` and its `message-hash` route answer 403). A clean
   replacement lifts this hold.
6. Staff, on the server:
   `infra/scripts/eipay-address.sh list` shows each flag with a link to the
   bill; `clear ID "Name"` accepts the bill and lifts any hold;
   `block ID "Name" "reason"` holds the account at once, and only `clear` lifts
   a hold placed by staff.

Things to know:

- Off unless `ANTHROPIC_API_KEY` is set (§1.13). Run `sql/address_rechecks.sql`
  once. If the table is missing or unreadable nobody is held: a fault in this
  feature must not stop every transfer.
- A hold stops new transfers only. The tier is not lowered, the account is not
  closed, and a transfer already under way completes.
- The hold is enforced where the server takes part. Someone calling the
  Paycrest contract directly from their own wallet, outside eipay.money, is
  outside our reach, as for every other limit.
- A bill in a landlord's or relative's name is flagged. That is common and
  honest; `clear` is the answer when staff are satisfied.
- A replacement bill is read by Claude only; it does not go back through Dojah.
- Staff are not notified: someone has to run `list`. A daily look is the
  minimum until an alert is added.
- Tried only against stand-ins for the API and the database
  (`address-recheck.test.ts`); not yet run with a real bill.

### 1.15 BVN or NIN with a selfie, through Dojah (17 Dec)

Paycrest accepts only a BVN or NIN from someone sending naira (§1.8), and Smile
ID has not enabled either for our account. Dojah confirmed on 16 Dec that both
are available to us, so this is a second way to hold one.

- **Where:** profile → "Sending naira?" → "Verify with BVN or NIN". Offered once
  the phone is verified, until a BVN or NIN is on record.
- **What the user gives:** the 11-digit number, a selfie taken in the page
  (camera, or the phone's camera app where the browser gives none) and consent.
- **What the server does** (`files/app/api/kyc/dojah-id/route.ts`):
  1. Dojah's liveness check on the selfie (`POST /api/v1/ml/liveness`).
  2. Dojah's selfie match against the register's photo
     (`POST /api/v1/kyc/bvn/verify` or `/nin/verify`, threshold 90).
  3. Refuses a number already verified on another account.
  4. Records the number, the register's name and date of birth, and keeps the
     selfie in the KYC bucket under `tier2/{wallet}/` as the audit record.
- **Tier:** a tier 1 account becomes tier 2. A tier 2 to 4 account keeps its
  tier; the BVN or NIN replaces the document on record (a passport, say), and
  only if the register's name is the name already verified.
- **Tries:** five, shared with the other identity checks. A try is returned
  when the fault is Dojah's or ours (outage, empty Dojah wallet, bad key).
- **Sandbox:** with `DOJAH_BASE_URL=https://sandbox.dojah.io` the people are
  invented, so no name or birth date is stored and the name comparison is
  skipped. The test numbers are BVN `22222222222` and NIN `70123456789`. An
  account verified this way holds a made-up BVN: do not send real naira on it.
- **Cost in production:** two charged calls per successful verification
  (liveness and match). `DOJAH_LIVENESS_CHECK=0` drops the first.
- **Not covered:** Dojah's webhooks (these calls answer at once, none is
  needed); other countries' IDs, which stay with Smile ID.
- Built from Dojah's published pages and tried against a stand-in
  (`dojah-id.test.ts`); not yet run against Dojah's sandbox or live service.

### 1.16 Sanctions screening of senders and companies, through Dojah (18 Dec)

eipay had no sanctions screening. This adds it for the person sending and for
a company applying for tier 4.

- **When:** the first time an identified account (tier 2 or higher) creates an
  order or prepares a wallet payout, and again once its last screening is
  older than `SANCTIONS_RESCREEN_DAYS` (30). Accounts that never send are never
  charged for.
- **What is sent to Dojah:** the verified name and date of birth
  (`POST /api/v2/aml/screening`, sanctions and politically-exposed-person
  lists, all watchlists, threshold 0.85). Adverse media is not requested.
- **What follows** (`files/app/lib/sanctions-screening.ts`):
  - nothing found → the transfer goes on;
  - a politically exposed person, warning list or other weaker match → the
    transfer goes on and staff are shown it (`review`);
  - a sanctions-list match → the account cannot send until staff decide
    (`hold`). The user is told only that the account is under review.
- **Staff:** `infra/scripts/eipay-screening.sh list` shows each open screening
  with our customer's name and birth date beside the listed person's.
  `clear ID "Name" "reason"` records that it is a different person;
  `block ID "Name" "reason"` confirms it. A reason is required both ways.
  A later re-screening that finds the same match on a cleared account comes
  back as `review`, not a new hold.
- **Modes** (`SANCTIONS_SCREENING`): unset, it enforces against Dojah's live
  service and only records against the sandbox, whose matches are invented.
- **When the check cannot be made** (enforcing): an account never screened
  does not send until it can; one screened before carries on. The same when
  our own record cannot be read or written, so run
  `sql/sanctions_screenings.sql` **before** switching to live Dojah keys, and
  keep the Dojah wallet funded: an empty wallet stops every new sender.
- **Companies (tier 4):** when staff list pending applications, each company
  is screened once by its registered name (`schema: organization`).
  `eipay-business.sh list` shows the result, and `approve` is refused while a
  sanctions match is undecided or the company could not be screened. The match
  is decided with `eipay-screening.sh`, like a sender's.
- **Recipients are not screened** (company decision, 18 Dec): a valid account
  to pay is enough. This leaves payments to a listed person undetected by us;
  it rests on the payout partner's own controls and should be put to counsel.
- **Also not covered:** guests and tier 1 accounts have no verified name to
  screen; ongoing monitoring by Dojah ($0.15 a person) is not switched on;
  nobody is alerted to a hold, staff must run `list`.
- Built from Dojah's published page and tried against a stand-in
  (`sanctions.test.ts`); not yet run against Dojah.

### 1.17 Privacy notice (18 Dec)

Sections 7.4 to 7.7 are added in English and French: the providers in use and
what each receives (Privy, Twilio, KudiSMS, Smile ID, Dojah, Anthropic,
Paycrest, Supabase), processing outside the user's country, sanctions
screening and the automatic reading of documents with the right to ask for a
person's review, and how long verification records are kept. The notice's date
becomes 18 December 2026. **Counsel has not reviewed this wording**, and 7.7
names no fixed period because the company has not set one.

## 2. Before eipay goes on the server: the leaked keys

The Drive zip contained eipay's live `.env`. Anyone who had the link has the
keys, including wallet private keys that can spend whatever those wallets hold.

1. Set the Drive file (original and every copy) to **Restricted**.
2. Move all funds out of the sponsor, cashback and any `PRIVATE_KEY` wallet into
   new wallets, today.
3. Replace every key the file held: Paycrest sender key, Privy app secret and
   wallet authorisation key, Supabase secret key, `ENCRYPTION_KEY` (with the
   re-encryption step in their runbook), `INTERNAL_API_KEY`, nTZS, Smile ID,
   Dojah, Twilio, KudiSMS, Brevo, Alchemy, LI.FI.
4. From now on a handover is repository access plus `.env.example`.

The new values go in one place only: `/root/DenghiPay/eipay.env` on the server.

## 3. Running it on the server

One-time. The Hetzner console garbles long pasted or typed strings, so tokens
and keys go through PowerShell (`ssh`/`scp` as `deploy`), and the console only
moves files.

1. **The code.** Clone into `/root/DenghiPay/eipay`, either from GitHub with
   access to the private repository, or from a `git bundle` copied up with
   `scp` (`git clone -b main /home/deploy/eipay.bundle eipay`).
2. **The keys.** Fill in `infra/eipay.env.template` on a PC. It lists every
   value, where in which dashboard to find it, and safe settings for the test
   phase. Save it as `eipay.env`, then:

   ```
   scp -i "$env:USERPROFILE\.ssh\denghipay" eipay.env deploy@62.238.23.185:~/
   ```

   and in the console, as root:

   ```
   mv /home/deploy/eipay.env /root/DenghiPay/eipay.env
   chown root:root /root/DenghiPay/eipay.env
   chmod 600 /root/DenghiPay/eipay.env
   ```

**Changing a value later.** Do not copy a fresh `eipay.env` over the one on
the server: it holds keys the deploy script generated once, and a new
`ENCRYPTION_KEY` makes saved recipients unreadable. Merge instead. Short values
can be typed in the console:

```
infra/scripts/eipay-env-set.sh SMILE_IDENTITY_PARTNER_ID OPERATOR_ADDRESS
```

A long key goes up in a small file holding only the new `KEY=value` lines
(`scp … smile.env deploy@62.238.23.185:~/`), then:

```
infra/scripts/eipay-env-set.sh --from /home/deploy/smile.env
```

The deploy script writes the values that follow from the deployment itself
(`APP_URL`, `NEXT_PUBLIC_APP_URL`, `SMILE_ID_CALLBACK_URL`, `PRIVY_JWKS_URL`)
and generates `INTERNAL_API_KEY`, `ENCRYPTION_KEY` and
`INJECTED_SESSION_SECRET` once. It strips Notepad's line endings.

In Privy, add `https://eipay.62.238.23.185.sslip.io` to the allowed domains.
The reconciliation worker (`supabase/functions/reconcile-pending-orders`) runs
in the Supabase project, not on this server; deploy it there.

Then, every time:

```
cd /root/DenghiPay/DenghiPay && git pull && TLS=1 EIPAY=1 infra/scripts/server-deploy.sh
```

The script refuses to build if the checkout contains an `.env`, if `eipay.env`
is missing, inside a repository, or not mode 600, if a required key is empty,
or if nTZS is configured without its webhook secret. The env file reaches the
build as a BuildKit secret, so no key is written into an image layer.

On first run it prints the **testers' password once**. Give it only to the
named testers. To issue a new one, delete the two `EIPAY_TEST_*` lines from
`.env` and re-run.

A run without `EIPAY=1` takes eipay off the public address again (MoraPay is
unaffected either way).

**The domain (eipay.money, bought 24 Nov, DNS at Cloudflare).** Layout:

| Name                | Serves                    | Cloudflare DNS record       |
| ------------------- | ------------------------- | --------------------------- |
| `eipay.money`       | eipay (testers' gate)     | A → 62.238.23.185, DNS only |
| `www.eipay.money`   | redirect to `eipay.money` | A → 62.238.23.185, DNS only |
| `app.eipay.money`   | MoraPay sender app        | A → 62.238.23.185, DNS only |
| `admin.eipay.money` | MoraPay back office       | A → 62.238.23.185, DNS only |

"DNS only" (grey cloud) so Let's Encrypt reaches Caddy directly. Proxying
through Cloudflare can come later with SSL/TLS mode "Full (strict)". Until
the domain sends mail, two TXT records stop anyone sending mail as it:
`@` → `v=spf1 -all`, and `_dmarc` → `v=DMARC1; p=reject;`.

Then, once:

```
TLS=1 EIPAY=1 PUBLIC_HOSTNAME=app.eipay.money ADMIN_HOSTNAME=admin.eipay.money EIPAY_HOSTNAME=eipay.money infra/scripts/server-deploy.sh
```

The script remembers these in `.env` (`TLS`, `EIPAY` and the three names), so
every later deploy is a plain `infra/scripts/server-deploy.sh`; a value given
again replaces the remembered one, and `EIPAY=0` takes eipay down. It writes
the eipay URLs into `eipay.env` and adds the `www` redirect for a bare domain.
Add `https://eipay.money` to Privy's allowed origins first; the old sslip.io
names stop being served.

Done 24 Nov: `eipay-check.sh` against `https://eipay.money` at 16:50 UTC, 21
passed, 0 failed; the tester's wallet and its balance carried over unchanged
(Privy keys the wallet to the user, not to the address).

## 4. The testers' gate

Everything at the eipay address asks for the testers' login (Caddy basic
authentication, `infra/caddy/eipay.caddy`), except the Smile ID callback, which
checks Smile ID's own signature. The nTZS webhook stays behind the gate while
Tanzania goes through Paycrest, because it accepts unsigned calls when nTZS is
not configured. eipay's own port is bound to the server's loopback, so the gate
cannot be walked around.

A tester signs in once; that response sets an HttpOnly, Secure cookie holding a
random gate token (`EIPAY_TEST_GATE_TOKEN`), valid 14 days, and requests with it
pass without asking again. Password-only basic authentication made the sign-in
box return every few clicks, because some requests (the app's service worker
among them) go out without the browser's cached credentials. The cookie is set
only on a response to a request that passed the password check.

The testers' password is drawn from letters and digits that cannot be misread
from a screen (no 0/O, 1/l/I), in groups of five, because the Hetzner console
cannot copy text and it is read off by eye.

The gate comes off with a reviewed change to `infra/caddy/eipay.caddy` that
cites the signed checklist in §6, not with an environment variable.

## 5. Integration test report

### 5.1 Automatic checks

After each deploy:

```
cd /root/DenghiPay/DenghiPay && infra/scripts/eipay-check.sh
```

It asks for the testers' password and checks, read-only: all services running
and the MoraPay ledger still balanced; HTTPS with a trusted certificate; the
gate refusing no login and a wrong password and admitting the testers; HTTP
redirecting to HTTPS; eipay's port unreachable from outside; live Paycrest
quotes through eipay for NGN, KES, UGX and TZS; and both callbacks reachable
without the gate yet rejecting an unsigned call. It writes the result to
`/root/DenghiPay/eipay-check-<time>.txt`. Attach that file to the report as it
was printed.

### 5.2 Checks by hand

Done by a named tester in the browser, each with the evidence noted. The
off-ramps are real payouts; keep them to the smallest amount each corridor
accepts and fund them from the account Clause 6.4 names.

| #   | Check                                                                           | Expected                                      | Result                                                | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Sign in with email (Privy embedded wallet)                                      | wallet address shown                          | Pass                                                  | wallet `0xb908…b66D`, 24 Nov                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 2   | KYC tier 1 (phone OTP)                                                          | tier 1 shown                                  |                                                       |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 3   | Recipient name check, a Nigerian bank account                                   | account name returned                         |                                                       |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 4   | Off-ramp USDT → NGN                                                             | recipient paid                                | Pass (second attempt; first hit the gas defect, §1.2) | 2 USDT on Polygon → ₦2,886.38 credited to a GTBank account, 24 Nov 16:21 EAT, 19 s; bank receipt (NIP session …736909009, sender shown as COGEL SARL, originating bank Nombank MFB); Paycrest order id and tx hash: to add                                                                                                                                                                                                                                                                                                                                                       |
| 5   | Off-ramp → KES (M-Pesa)                                                         | recipient paid                                |                                                       | order id, tx hash                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 6   | Off-ramp → UGX (MTN or Airtel)                                                  | recipient paid                                | Pass                                                  | 0.5 USDT on Polygon → UGX 2,136.96 to an MTN Mobile Money number, 24 Nov 17:56 EAT, 93 s, receipt of the recipient confirmed by them; tx `0x8141186c…7e15709b`; Paycrest order id: to add                                                                                                                                                                                                                                                                                                                                                                                        |
| 7   | Off-ramp → TZS (Tigo, Airtel or Halopesa)                                       | recipient paid                                | Pass (third attempt)                                  | 28 Nov 23:41 EAT: 1.5 USDT on Polygon → TSh 4,053.03 to a Tigo Pesa number, 25 s, tx `0x23672b75…29657e19`, description "Transfer Test". Recipient's SMS (from SasaPay, 23:48): "QUICKNODE TECHNOLOGIES LTD has transferred TZS 4053.03 to your TIGO account …", without the description. The two earlier orders of the same amount to a Vodacom M-Pesa number were taken by no provider and refunded in full (row 8): the amount was not the cause, Vodacom M-Pesa has no provider behind it. Receipt shows "Expat Groupe" and no QR code (build patch confirmed in production) |
| 8   | Order that cannot be fulfilled (wrong account)                                  | refunded to the sender's wallet               | Pass                                                  | Shown by the two unfilled Tanzania orders (28 Nov): status went pending → refunding → refunded and the 1.5 USDT returned to the wallet each time (balance 5.00 → 6.50); refund by Paycrest's gateway `refund(_fee=0, …)`, tx `0xa1944b01…12d5b5c`, full amount, no fee; no cancellation reason shown                                                                                                                                                                                                                                                                             |
| 9   | Transaction history after a reload                                              | all of the above listed with the right status |                                                       | screenshot                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 10  | Status reaches its end with the browser closed                                  | final status on return                        |                                                       | order id                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 11  | Smile ID sandbox: tier 2 with a Nigerian BVN                                    | tier 2; name, number, birth date saved        |                                                       | Smile ID job id; the profile row in Supabase                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 12  | Smile ID sandbox: tier 2 with a passport, once each for Kenya, Tanzania, Uganda | tier 2; name and number saved                 |                                                       | job ids; whether Smile ID returned an ID number, per country                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 13  | Smile ID sandbox: a job that fails                                              | refused, one try used, tier unchanged         |                                                       | job id, Smile ID's reason as shown                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 14  | Smile ID sandbox: a slow job                                                    | "pending", then tier 2 by the callback        |                                                       | job id, the callback line in `docker logs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 15  | Cross-border remit NGN → UGX by a tier-2 user                                   | recipient paid                                |                                                       | both Paycrest order ids                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

### 5.3 Verdict

Fill in from 5.1 and 5.2 only. A row with no evidence is not a pass.
Acceptance of Milestone 2, and so the balance payment, is the Clients'
decision under the Agreement; this report is the evidence for it.

**24 Nov 2026.** eipay runs on Company infrastructure at `https://eipay.money`
on Company-held accounts; the automatic checks pass 21 of 21; live payouts to
Nigeria (bank) and Uganda (MTN) completed and were confirmed by the
recipients. KES and TZS payouts were quoted live by Paycrest through eipay but
not yet sent; they use the same code path as the two that passed. The
cross-border remit and KYC tiers 2–3 wait on Smile ID onboarding, which is the
one external dependency outstanding. On that evidence the Lead Engineer
recommends acceptance of Milestone 2 and the balance payment, with the
developers' closing items (old keys revoked in writing, eipay.myludus.me
taken down, upstream licence and component list) and the findings in §1
carried forward as the Company's own work. The signed report is a PDF kept
outside this repository, because it names the parties.

## 6. Go-live checklist (before the gate comes off)

Each item needs a name and a date.

| Item                                                                                                 | Owner                | Done |
| ---------------------------------------------------------------------------------------------------- | -------------------- | ---- |
| All keys in §2 replaced; old wallets empty (sponsor wallet: reported emptied 18 Nov)                 | Developers           |      |
| Operating entity decided; legal pages, Paycrest KYB and service accounts all name it                 | Company / counsel    |      |
| Paycrest KYB file current (owners, addresses, operators, countries); third-party login email removed | Company              |      |
| Sender Business Agreement read and accepted by an authorised signatory of the Sender Business        | Company              |      |
| New Paycrest key in use; every older key revoked; developers' public copy no longer on this account  | Company              |      |
| AML/KYC and transaction-monitoring policies written (Sender Agreement §7)                            | Company / counsel    |      |
| Sanctions screening of sender and recipient before every order, blocking                             | Developers           |      |
| Settlement statement corrected to match the code (§1.1)                                              | Developers           |      |
| Counsel's written view: custody (§1.1), licences per country, Russian residents                      | Counsel              |      |
| Operator entity in Terms and Privacy corrected                                                       | Company / counsel    |      |
| Upstream licence named and cleared; component list delivered                                         | Developers           |      |
| Production KYC limits set                                                                            | Company / counsel    |      |
| Supabase region and data-processing agreements                                                       | Developers / Company |      |
| Real domain, monitoring, backups tested by a restore                                                 | Company              |      |
| Integration test report (§5) complete                                                                | Lead Engineer        |      |
| Go-live approved                                                                                     | Company (name, date) |      |
