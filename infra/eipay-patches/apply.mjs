// Fixes and rebranding applied to the eipay source at image build time, on
// top of the developers' unmodified checkout. Run from the checkout root by
// infra/docker/eipay.Dockerfile:
//
//   node /tmp/eipay-patches/apply.mjs
//
// Each change names an exact block of their code and its replacement. If the
// replacement is already there (they made the change upstream) it is skipped;
// if neither is there the build stops, because the code around it changed and
// someone has to look. Nothing is matched loosely.
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Whole files of our own (never copies of theirs), added beside their code:
// everything under files/ goes to the same path in the checkout. If they add
// a file of the same name the build stops rather than overwrite it.
const ownFiles = join(dirname(fileURLToPath(import.meta.url)), 'files');
let added = 0;
if (existsSync(ownFiles)) {
  for (const entry of readdirSync(ownFiles, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const from = join(entry.parentPath, entry.name);
    const to = from.slice(ownFiles.length + 1);
    if (existsSync(to) && readFileSync(to, 'utf8') !== readFileSync(from, 'utf8')) {
      console.error(`eipay patch: ${to} now exists in their code — review it`);
      process.exit(1);
    }
    cpSync(from, to);
    added++;
  }
}
console.log(`eipay patches: ${added} own files added`);

// Their files replaced whole by ours of the same name: the app icons and
// favicon, which are images and cannot be patched block by block. The file
// must still exist in their code, or the build stops.
const replacements = join(dirname(fileURLToPath(import.meta.url)), 'replace');
let replaced = 0;
if (existsSync(replacements)) {
  for (const entry of readdirSync(replacements, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const from = join(entry.parentPath, entry.name);
    const to = from.slice(replacements.length + 1);
    if (!existsSync(to)) {
      console.error(`eipay patch: ${to} is no longer in their code — review it`);
      process.exit(1);
    }
    cpSync(from, to);
    replaced++;
  }
}
console.log(`eipay patches: ${replaced} of their files replaced`);

const changes = [
  {
    what: 'first-transfer gas limit 120,000 → 500,000 (Polygon tx 0xdcc6a165…a521bffe, 24 Nov)',
    // docs/EIPAY_INTEGRATION.md §1.2: the combined EIP-7702 delegation and
    // execute transaction ran out of gas inside the batch. The execute-only
    // path already uses 500,000; only gas used is paid.
    file: 'app/lib/bundler/executeSponsored.ts',
    original: 'const RE_DELEGATE_GAS = BigInt(120000);',
    replacement: 'const RE_DELEGATE_GAS = BigInt(500000);',
  },
  {
    what: 'receipt header: Expat Groupe instead of the eipay logo',
    // Brand decided 24 Nov, pending the official logo.
    file: 'app/components/PDFReceipt.tsx',
    original: `          {/* eslint-disable-next-line jsx-a11y/alt-text */}
          <Image src="/icons/eipay/eipay-icon-amber.png" style={styles.logo} />`,
    replacement: `          <Text style={{ fontSize: 18, fontWeight: 700, color: "#121217" }}>
            Expat Groupe
          </Text>`,
  },
  {
    what: 'receipt: drop the eipay.app QR code and its invitation',
    // The QR image and text sent customers to the developers' own site.
    file: 'app/components/PDFReceipt.tsx',
    original: `          <View style={styles.qrSection}>
            {/* eslint-disable-next-line jsx-a11y/alt-text */}
            <Image src="/images/eipay-qr-code.png" style={styles.qrCode} />
            <View>
              <Text style={styles.qrText}>Make more transactions</Text>
              <Text style={styles.qrText}>
                on <Text style={styles.eipay}>eipay</Text>
              </Text>
            </View>
          </View>
`,
    replacement: '',
  },
  {
    what: 'receipt footer: Expat Groupe instead of eipay.app',
    file: 'app/components/PDFReceipt.tsx',
    original: `          <Text style={styles.footerText}>eipay.app</Text>`,
    replacement: `          <Text style={styles.footerText}>Expat Groupe</Text>`,
  },
  // ---------------------------------------------------------------------------
  // Smile ID (KYC tier 2). docs/EIPAY_INTEGRATION.md §1.4. Written by reading
  // eipay at 0023755 and smile-identity-core 3.1.0, and exercised by
  // infra/eipay-patches/smile-id.test.ts with Smile ID replaced by a stub.
  // ---------------------------------------------------------------------------
  {
    what: "Smile ID: BVN and NIN compare the face with the ID authority's photo; documents go to Document Verification",
    // Their choice of product: BVN/NIN → Enhanced KYC (5), a number lookup that
    // never looks at the selfie the user just took; driving licence → Document
    // Verification (6); every other document → Biometric KYC (1) with no ID
    // number, although their own catalogue (id_types.json) marks all 1,346 of
    // those "doc_verification". Now: BVN/NIN → Biometric KYC (1) with the number
    // entered, every document → Document Verification (6). The number-format
    // check in smileIdIdValidation.ts keeps its own copy of the old rule.
    file: 'app/lib/smileID.ts',
    original: `import {
  getJobTypeForIdType,
  validateSmileIdIdInfo,
  SmileIdValidationError,
  type SmileIDIdInfo,
} from "./smileIdIdValidation";

export {
  getJobTypeForIdType,
  validateSmileIdIdInfo,
  SmileIdValidationError,
  type SmileIDIdInfo,
};
`,
    replacement: `import {
  getJobTypeForIdType as getNumberFormatJobType,
  validateSmileIdIdInfo,
  SmileIdValidationError,
  type SmileIDIdInfo,
} from "./smileIdIdValidation";

export { validateSmileIdIdInfo, SmileIdValidationError, type SmileIDIdInfo };

/** ID types checked by number against the ID authority (BVN, NIN). */
export function isSmileIdNumberLookupType(idType: string): boolean {
  return getNumberFormatJobType(idType) === 5;
}

/**
 * The Smile ID product a submission uses. 1 = Biometric KYC: the number is
 * looked up at the ID authority and the selfie compared with the authority's
 * photo. 6 = Document Verification: the photographed document is checked and
 * the selfie compared with the document.
 */
export function getJobTypeForIdType(idType: string): number {
  return isSmileIdNumberLookupType(idType) ? 1 : 6;
}

/** True/false as Smile ID sends it: a boolean on some surfaces, a string on others. */
export function smileIdFlag(value: unknown): boolean {
  return value === true || value === "true";
}

/**
 * Smile ID's verdict on one finished job. A job that succeeded is not enough
 * for BVN/NIN: the authority must also have confirmed the number, or a job
 * approved on the selfie alone while the authority was unreachable would pass.
 */
export function isSmileIdJobVerified(
  idType: string | null | undefined,
  job: { job_complete?: unknown; job_success?: unknown },
  actions: Record<string, unknown> | null | undefined,
): boolean {
  if (!smileIdFlag(job.job_complete) || !smileIdFlag(job.job_success)) {
    return false;
  }
  if (idType && isSmileIdNumberLookupType(idType)) {
    return actions?.Verify_ID_Number === "Verified";
  }
  return true;
}

function smileIdText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || /^not (available|applicable|provided)$/i.test(text)) {
    return undefined;
  }
  return text;
}

/**
 * Name, ID number and date of birth as Smile ID returns them (FullName,
 * IDNumber, DOB on the job result). The date is kept only as YYYY-MM-DD: the
 * column is a date, and a document read by OCR can carry anything.
 */
export function readSmileIdPersonalInfo(
  result: Record<string, unknown> | null | undefined,
): { full_name?: string; id_number?: string; dob?: string } {
  const r = result ?? {};
  const dob = smileIdText(r.DOB);
  // Smile ID's sandbox answers with a test person ("JOE LEO DOE", 15 Dec).
  // Saved as the user's name, it made eipay refuse their own bank account
  // as "not in your name". In sandbox the name the user gave is kept.
  const sandbox = resolveSmileIdServerConfig().sidServerMode === "0";
  return {
    full_name: sandbox ? undefined : smileIdText(r.FullName),
    id_number: smileIdText(r.IDNumber),
    dob: dob && /^\\d{4}-\\d{2}-\\d{2}$/.test(dob) ? dob : undefined,
  };
}
`,
  },
  {
    what: 'Smile ID: send BVN/NIN as an entered number, digits only, a NIN as NIN_V2',
    // "entered" is what makes Biometric KYC look the number up at the authority.
    file: 'app/lib/smileID.ts',
    original: `    const smileIdResult = await connection.submit_job(
      smileIdPartnerParams,
      images,
      id_info,
      options,
    );`,
    replacement: `    const smileIdResult = await connection.submit_job(
      smileIdPartnerParams,
      images,
      isSmileIdNumberLookupType(id_info.id_type)
        ? {
            ...id_info,
            // Smile ID support, 8 Dec: "use NIN_V2 rather than NIN_SLIP".
            id_type: /^NIN/i.test(id_info.id_type) ? "NIN_V2" : id_info.id_type,
            id_number: (id_info.id_number ?? "").replace(/\\D/g, ""),
            entered: "true",
          }
        : id_info,
      options,
    );`,
  },
  {
    what: 'Smile ID route: import the shared verdict and personal-details readers',
    file: 'app/api/kyc/smile-id/route.ts',
    original: `import {
  submitSmileIDJob,
  SmileIdValidationError,
  getJobTypeForIdType,
  type SmileIDIdInfo,
} from "@/app/lib/smileID";`,
    replacement: `import {
  submitSmileIDJob,
  SmileIdValidationError,
  getJobTypeForIdType,
  isSmileIdJobVerified,
  readSmileIdPersonalInfo,
  smileIdFlag,
  type SmileIDIdInfo,
} from "@/app/lib/smileID";`,
  },
  {
    what: "Smile ID route: a job still being checked is 'pending', not a failure",
    // Document checks can go to a human reviewer and outlast the ~80 s the
    // request waits. Their code answered "verification failed" and the user
    // lost one of three tries, while the callback might promote them later.
    // The modal already knows "pending" and polls /api/kyc/status. Only the
    // document's country and type are noted for the callback, never a number:
    // an unverified number would join this wallet to its real owner's limits.
    file: 'app/api/kyc/smile-id/route.ts',
    original: `    let smileIdResult: SmileIdResultType = { job_complete: false };
`,
    replacement: `    let smileIdResult: SmileIdResultType = { job_complete: false };
    const answerPending = async (pendingJobId: string) => {
      if (tierFrom < 2) {
        const { error: pendingSaveError } = await supabaseAdmin
          .from("user_kyc_profiles")
          .update({ id_type: id_info.id_type, id_country: id_info.country })
          .eq("wallet_address", walletAddress);
        if (pendingSaveError) {
          report.failed({
            ...idContext,
            ...attemptContext,
            stage: "profile_update",
            reason: "supabase_error",
            provider: "supabase",
            providerCode: pendingSaveError.code,
            detail: pendingSaveError.message,
            tierFrom,
            jobId: pendingJobId,
          });
        }
      }
      report.noop({
        ...idContext,
        ...attemptContext,
        stage: "provider_verify",
        reason: "provider_pending",
        tierFrom,
        jobId: pendingJobId,
        jobType: getJobTypeForIdType(id_info.id_type),
        statusCode: 200,
      });
      return NextResponse.json({
        status: "pending",
        message: "Verification is still being checked.",
      });
    };
`,
  },
  {
    what: 'Smile ID route: read the verdict and details from where Smile ID puts them',
    // The job status carries ResultText, Actions, FullName, IDNumber and DOB
    // under \`result\`; their code looked for them one level up.
    file: 'app/api/kyc/smile-id/route.ts',
    original: `      smileIdResult = { job_complete: false, ...result.smileIdResult };
`,
    replacement: `      const smileNested = result.smileIdResult?.result;
      smileIdResult = {
        job_complete: false,
        ...(smileNested && typeof smileNested === "object" ? smileNested : {}),
        ...result.smileIdResult,
      };
`,
  },
  {
    what: 'Smile ID route: waiting for the result timed out → pending',
    file: 'app/api/kyc/smile-id/route.ts',
    original: `      // Misconfiguration and Smile ID transport failures both land here, and
      // both look identical to the user ("verification failed").
      report.failed({`,
    replacement: `      // The job was accepted and is still running: smile-identity-core gave
      // up polling for its result. The callback finishes it.
      if (
        err instanceof Error &&
        err.message === "Timeout waiting for job status response."
      ) {
        return await answerPending("");
      }
      // Misconfiguration and Smile ID transport failures both land here, and
      // both look identical to the user ("verification failed").
      report.failed({`,
  },
  {
    what: "Smile ID route: one rule for pass or fail, the same as the callback's",
    file: 'app/api/kyc/smile-id/route.ts',
    original: `    const actions = smileIdResult?.Actions;
    const isEnhancedKyc = actions?.Verify_ID_Number !== undefined;
    const isBiometricKyc = !isEnhancedKyc;

    let verificationSuccess = false;

    if (isEnhancedKyc) {
      // Enhanced KYC: Check if ID verification passed
      verificationSuccess = actions.Verify_ID_Number === "Verified";
    } else if (isBiometricKyc) {
      // Biometric KYC: job is complete — check whether it succeeded
      verificationSuccess =
        smileIdResult.job_complete && smileIdResult.job_success;
    }
`,
    replacement: `    if (!smileIdFlag(smileIdResult.job_complete)) {
      return await answerPending(job_id);
    }

    const verificationSuccess = isSmileIdJobVerified(
      id_info.id_type,
      smileIdResult,
      smileIdResult?.Actions,
    );
`,
  },
  {
    what: 'Smile ID route: save the name, ID number and date of birth Smile ID returned',
    // Without them the cross-border remit has no sender name or ID document
    // to give Paycrest, which refuses the order.
    file: 'app/api/kyc/smile-id/route.ts',
    original: `    const smileIdInfo = smileIdResult?.id_info || {};
`,
    replacement: `    const smileIdInfo: Record<string, string | undefined> =
      readSmileIdPersonalInfo(smileIdResult);
`,
  },
  {
    what: 'Smile ID callback: import the shared verdict and personal-details readers',
    file: 'app/api/kyc/smile-id/callback/route.ts',
    original: `import { getSmileIdJobStatus } from "@/app/lib/smileID";`,
    replacement: `import {
  getSmileIdJobStatus,
  isSmileIdJobVerified,
  readSmileIdPersonalInfo,
} from "@/app/lib/smileID";`,
  },
  {
    what: 'Smile ID callback: a confirmed ID number no longer overrides a failed job',
    // Their rule promoted the user whenever the number was "Verified", even if
    // the job itself failed (for instance on the face comparison).
    file: 'app/api/kyc/smile-id/callback/route.ts',
    original: `    const statusIsEnhancedKyc = statusActions.Verify_ID_Number !== undefined;
    // SmileID returns booleans or "true"/"false" strings depending on surface
    const flag = (v: unknown) => v === true || v === "true";
    const confirmed = statusIsEnhancedKyc
      ? statusActions.Verify_ID_Number === "Verified"
      : flag(jobStatus?.job_complete) && flag(jobStatus?.job_success);
`,
    replacement: `    const reportedIdType = jobStatus?.result?.IDType;
    const confirmed = isSmileIdJobVerified(
      existing.id_type ??
        (typeof reportedIdType === "string" ? reportedIdType : null),
      jobStatus ?? {},
      statusActions,
    );
`,
  },
  {
    what: 'Smile ID callback: read the personal details from where Smile ID puts them',
    file: 'app/api/kyc/smile-id/callback/route.ts',
    original: `    signedIdInfo = statusResult.id_info ?? statusResult.ID_Info ?? {};
`,
    replacement: `    signedIdInfo = readSmileIdPersonalInfo(statusResult);
`,
  },
  {
    what: 'Smile ID callback: check the newly confirmed ID number against other accounts',
    // The number is written only next to the country and type the submission
    // noted; two of the three would match every holder of that document type.
    file: 'app/api/kyc/smile-id/callback/route.ts',
    original: `  if (
    newTier >= 2 &&
    existing.id_number &&
    existing.is_injected_wallet !== true
  ) {
    const { data: idOwner, error: idOwnerError } = await supabaseAdmin
      .from("user_kyc_profiles")
      .select("wallet_address")
      .eq("id_country", existing.id_country)
      .eq("id_type", existing.id_type)
      .eq("id_number", existing.id_number)
`,
    replacement: `  const idNumberForProfile: string | undefined =
    (existing.id_country && existing.id_type
      ? smileIdInfo.id_number
      : undefined) ||
    existing.id_number ||
    undefined;
  if (
    newTier >= 2 &&
    idNumberForProfile &&
    existing.is_injected_wallet !== true
  ) {
    const { data: idOwner, error: idOwnerError } = await supabaseAdmin
      .from("user_kyc_profiles")
      .select("wallet_address")
      .eq("id_country", existing.id_country)
      .eq("id_type", existing.id_type)
      .eq("id_number", idNumberForProfile)
`,
  },
  {
    what: 'Smile ID callback: save the confirmed ID number and give the tries back',
    file: 'app/api/kyc/smile-id/callback/route.ts',
    original: `      ...(smileIdInfo.dob ? { date_of_birth: smileIdInfo.dob } : {}),
`,
    replacement: `      ...(smileIdInfo.dob ? { date_of_birth: smileIdInfo.dob } : {}),
      ...(idNumberForProfile ? { id_number: idNumberForProfile } : {}),
      attempts: 0,
`,
  },
  {
    what: 'privacy policy (English): contact@eipay.money instead of contact@eipay.com',
    // eipay.com is not the Company's domain; a customer's request sent there
    // reaches someone else (docs/EIPAY_INTEGRATION.md §1.5).
    file: 'app/components/PrivacyPolicy.tsx',
    original: `        <Link href="mailto:contact@eipay.com" className="font-bold text-blue-500">
          contact@eipay.com
        </Link>`,
    replacement: `        <Link href="mailto:contact@eipay.money" className="font-bold text-blue-500">
          contact@eipay.money
        </Link>`,
  },
  {
    what: 'privacy policy (French): contact@eipay.money instead of contact@eipay.com',
    // eipay.com is not the Company's domain; a customer's request sent there
    // reaches someone else (docs/EIPAY_INTEGRATION.md §1.5).
    file: 'app/components/PrivacyPolicyFr.tsx',
    original: `        <Link href="mailto:contact@eipay.com" className="font-bold text-blue-500">
          contact@eipay.com
        </Link>`,
    replacement: `        <Link href="mailto:contact@eipay.money" className="font-bold text-blue-500">
          contact@eipay.money
        </Link>`,
  },
  {
    what: 'Smile ID: offer for Nigeria only the documents Smile ID verifies there',
    // Smile ID support, 8 Dec: for Nigeria, Document Verification covers
    // "passports, voter's cards and driver's licences alone". The four types
    // removed here would be refused by Smile ID and cost the user a try. (Its
    // public coverage page, dated June 2026, still lists them; the answer for
    // this account is the one followed.)
    file: 'app/api/kyc/smile-id/id_types.json',
    original: `            { "type": "BVN", "verification_method": "biometric_kyc" },
            { "type": "DRIVERS_LICENSE", "verification_method": "doc_verification" },
            { "type": "IDENTITY_CARD", "verification_method": "doc_verification" },
            { "type": "NIN_SLIP", "verification_method": "biometric_kyc" },
            { "type": "PASSPORT", "verification_method": "doc_verification" },
            { "type": "REGISTRATION_CERTIFICATE", "verification_method": "doc_verification" },
            { "type": "RESIDENT_ID", "verification_method": "doc_verification" },
            { "type": "TRAVEL_DOC", "verification_method": "doc_verification" },
            { "type": "VOTER_ID", "verification_method": "doc_verification" }
          ]`,
    replacement: `            { "type": "BVN", "verification_method": "biometric_kyc" },
            { "type": "DRIVERS_LICENSE", "verification_method": "doc_verification" },
            { "type": "NIN_SLIP", "verification_method": "biometric_kyc" },
            { "type": "PASSPORT", "verification_method": "doc_verification" },
            { "type": "VOTER_ID", "verification_method": "doc_verification" }
          ]`,
  },
  {
    what: 'Smile ID: the sandbox outcome is chosen on the server, never by the browser',
    // Smile ID's legacy sandbox returns approval, rejection or provisional
    // approval according to partner_params.sandbox_result ("0", "1", "2";
    // support, 8 Dec). Their code passes the browser's partner_params through
    // unchanged, so in sandbox mode any user could approve themselves by
    // adding the key. It is dropped from what the browser sent and taken from
    // SMILE_ID_SANDBOX_RESULT instead, and only while the server is in
    // sandbox mode; Smile ID ignores it in production in any case.
    file: 'app/lib/smileID.ts',
    original: `  const smileIdPartnerParams = {
    ...partner_params,
    user_id,
    job_id,
    job_type: jobType,
  };`,
    replacement: `  const browserPartnerParams = { ...partner_params };
  delete browserPartnerParams.sandbox_result;
  const sandboxResult = process.env.SMILE_ID_SANDBOX_RESULT?.trim() ?? "";
  const smileIdPartnerParams = {
    ...browserPartnerParams,
    user_id,
    job_id,
    job_type: jobType,
    ...(sidServerMode === "0" && ["0", "1", "2"].includes(sandboxResult)
      ? { sandbox_result: sandboxResult }
      : {}),
  };`,
  },
  {
    what: 'phone codes: Nigerian numbers go through Twilio until KudiSMS is set up',
    // KudiSMS issues its OTP app name and template codes only after the four
    // Nigerian networks approve a corporate sender ID (14 Dec), which takes
    // days and may not be granted to a company registered outside Nigeria.
    // Until all three KudiSMS values are present, +234 numbers take the same
    // Twilio Verify route as every other country. The provider is stored with
    // the pending code, so checking the code follows the route that sent it.
    file: 'app/lib/phone-validation.ts',
    original: `    const isNigerian = country === "NG";`,
    replacement: `    const kudiSmsReady = ["KUDISMS_API_KEY", "KUDISMS_APP_NAME_CODE", "KUDISMS_TEMPLATE_CODE"].every(
      (key) => (process.env[key] ?? "").trim() !== "",
    );
    const isNigerian = country === "NG" && kudiSmsReady;`,
  },
  {
    what: "phone codes: the SMS service's own error is logged, not shown to the user",
    // 14 Dec: a tester's screen showed Twilio's refusal word for word, with the
    // account id and a link into the operator's Twilio console. The detail
    // stays in the kyc log line just above; the user gets a plain sentence.
    file: 'app/api/phone/send-otp/route.ts',
    original: `        {
          success: false,
          error: result.error || result.message,
        },
        { status: 400 },`,
    replacement: `        {
          success: false,
          error: "We couldn't send your verification code. Please try again in a few minutes.",
        },
        { status: 400 },`,
  },
  {
    what: "phone codes: a failed code check shows a plain sentence, not the SMS service's error",
    file: 'app/api/phone/verify-otp/route.ts',
    original: `            error:
              checkResult.error ||
              "Invalid or expired code. Please try again or request a new code.",`,
    replacement: `            error: "Invalid or expired code. Please try again or request a new code.",`,
  },
  {
    what: "tier 3: a helper that gives a try back when the fault was not the user's",
    // docs/EIPAY_INTEGRATION.md §1.7, finding 3. Tier 2's route already does
    // this for Smile ID outages; tier 3 charged a try for our own storage
    // faults and for Dojah being unreachable.
    file: 'app/api/kyc/tier3-verify/route.ts',
    original: `const SIGNED_URL_EXPIRY_SEC = 3600;`,
    replacement: `const SIGNED_URL_EXPIRY_SEC = 3600;

async function giveTryBack(walletAddress: string, countAfterThisTry: unknown) {
  const count = Number(countAfterThisTry);
  if (!Number.isFinite(count) || count < 1) return;
  const { error } = await supabaseAdmin
    .from("user_kyc_profiles")
    .update({ attempts: count - 1 })
    .eq("wallet_address", walletAddress);
  if (error) {
    emitKycEvent({
      step: "address_verification",
      outcome: "error",
      targetTier: 3,
      walletAddress,
      stage: "attempt_restore",
      reason: "supabase_error",
      detail: error.message,
    });
  }
}`,
  },
  {
    what: 'tier 3: a storage fault shows a plain sentence and does not cost a try',
    // Finding 2: the user was shown Supabase's message and instructions to
    // create a bucket. The detail is in the kyc log line that follows.
    file: 'app/api/kyc/tier3-verify/route.ts',
    original: `      const errorText = bucketMissing
        ? \`\${msg} Create the "\${KYC_BUCKET}" bucket in Supabase (Dashboard → Storage, or migration), or set KYC_DOCUMENTS_BUCKET to an existing private bucket.\`
        : msg ||
          "Failed to upload document. Ensure the KYC storage bucket exists.";`,
    replacement: `      const errorText = "We couldn't save your document. Please try again in a few minutes.";
      await giveTryBack(walletAddress, newAttemptCount);`,
  },
  {
    what: 'tier 3: Dojah being unreachable shows a plain sentence, removes the upload and does not cost a try',
    file: 'app/api/kyc/tier3-verify/route.ts',
    original: `    const dojahResult = await verifyUtilityBill(signedUrl, addressData);`,
    replacement: `    let dojahResult: Awaited<ReturnType<typeof verifyUtilityBill>>;
    try {
      dojahResult = await verifyUtilityBill(signedUrl, addressData);
    } catch (providerError) {
      // Not configured, timed out, refused our key or answered with an error:
      // none of it says anything about the user's document.
      await supabaseAdmin.storage.from(KYC_BUCKET).remove([path]);
      await giveTryBack(walletAddress, newAttemptCount);
      report.failed({
        ...addressContext,
        ...attemptContext,
        stage: "provider_verify",
        reason: "provider_unavailable",
        detail: providerError instanceof Error ? providerError.message : String(providerError),
        statusCode: 502,
      });
      return NextResponse.json(
        {
          success: false,
          error:
            "We couldn't check your document just now. Please try again in a few minutes. This attempt was not counted.",
        },
        { status: 502 },
      );
    }`,
  },
  {
    what: 'tier 3: an unexpected fault shows a plain sentence, not the underlying error',
    file: 'app/api/kyc/tier3-verify/route.ts',
    original: `    // Dojah often returns JSON in the thrown message; avoid double-encoding for clients.
    let message = raw;
    if (raw.trim().startsWith("{")) {
      try {
        const parsed = JSON.parse(raw) as { error?: string; message?: string };
        message =
          (typeof parsed.error === "string" && parsed.error) ||
          (typeof parsed.message === "string" && parsed.message) ||
          raw;
      } catch {
        // keep raw
      }
    }
    return NextResponse.json(
      { success: false, error: message || "Verification failed" },
      { status: 500 },
    );`,
    replacement: `    return NextResponse.json(
      { success: false, error: "Something went wrong on our side. Please try again in a few minutes." },
      { status: 500 },
    );`,
  },
  {
    what: 'cross-border transfer: never price fiat-to-fiat with a stablecoin rate',
    // 15 Dec: ₦3,000 → Tanzania showed "recipient receives TSh4,520,250" at
    // "1 NGN ~ 1,506.75 TZS" (the true figure is about TSh 5,500). Paycrest
    // had no provider for the second leg, so the cross-border rate was 0, and
    // the form fell back to the ordinary quote, which is naira per USDC, and
    // multiplied the naira by it. With no cross-border rate the form now has
    // no rate: nothing is computed and the Send button stays off.
    file: 'app/pages/TransactionForm.tsx',
    original: `  const effectiveRate = unifiedRateValue > 0 ? unifiedRateValue : rate;`,
    replacement: `  const remitRateMissing = currentFlow.flow === "remit" && !(unifiedRateValue > 0);
  const effectiveRate = unifiedRateValue > 0 ? unifiedRateValue : remitRateMissing ? 0 : rate;

  // An amount computed from an earlier rate must not stay on screen once the
  // cross-border rate is gone.
  useEffect(() => {
    if (remitRateMissing && !isFetchingUnifiedRate && Number(amountReceived) > 0) {
      setValue("amountReceived", 0, { shouldDirty: true });
    }
  }, [remitRateMissing, isFetchingUnifiedRate, amountReceived, setValue]);`,
  },
  {
    what: 'cross-border transfer: ask Paycrest about the amount being sent, not always 100 USDC',
    // 15 Dec: "no provider available for USDC to TZS conversion with amount
    // 100 on base" for a ₦3,000 (about 2 USDC) transfer, while
    // infra/scripts/eipay-routes.sh showed base selling USDC for TZS at 5
    // units. Their hook priced both legs at 100 USDC whatever was typed, so a
    // route that takes small payouts only looked closed. It now learns the
    // price of a dollar from a 5-unit quote (100 if that one is refused), works
    // out how many USDC the typed amount is, and prices both legs at that.
    file: 'app/hooks/useUnifiedRate.ts',
    original: `          const [leg1Res, leg2Res] = await Promise.all([
            fetchRate({
              token: "USDC",
              amount: 100,
              currency: fromCurr,
              network: "base",
              side: "buy",
            }),
            fetchRate({
              token: "USDC",
              amount: 100,
              currency: toCurr,
              network: "base",
              side: "sell",
            }),
          ]);`,
    replacement: `          const quoteBothLegs = (usdc: number) =>
            Promise.all([
              fetchRate({
                token: "USDC",
                amount: usdc,
                currency: fromCurr,
                network: "base",
                side: "buy",
              }),
              fetchRate({
                token: "USDC",
                amount: usdc,
                currency: toCurr,
                network: "base",
                side: "sell",
              }),
            ]);
          let quotedUsdc = 5;
          let [leg1Res, leg2Res] = await quoteBothLegs(quotedUsdc).catch(() => {
            quotedUsdc = 100;
            return quoteBothLegs(quotedUsdc);
          });
          const sentFiat = Number(amountSent) || 0;
          const receivedFiat = Number(amountReceived) || 0;
          const dollarBuyPrice = Number(leg1Res.data) || 0;
          const dollarSellPrice = Number(leg2Res.data) || 0;
          const typedUsdc =
            isReceiveInputActive && receivedFiat > 0 && dollarSellPrice > 0
              ? receivedFiat / dollarSellPrice
              : sentFiat > 0 && dollarBuyPrice > 0
                ? sentFiat / dollarBuyPrice
                : 0;
          const usdcToQuote = Math.round(typedUsdc * 100) / 100;
          if (usdcToQuote > 0 && usdcToQuote !== quotedUsdc) {
            [leg1Res, leg2Res] = await quoteBothLegs(usdcToQuote);
          }`,
  },
  {
    what: 'cross-border transfer: Confirm also asks Paycrest about the amount being sent',
    // 15 Dec, after the form was fixed: the review screen showed the right
    // amount (₦3,000 → TSh 5,394) and Confirm failed with the same "no
    // provider … with amount 100 on base". Confirm fetches both rates again,
    // again at 100 USDC. Same remedy as in useUnifiedRate.
    file: 'app/pages/TransactionPreview.tsx',
    original: `          const [sellRateRes, buyRateRes] = await Promise.all([
            fetchRate({
              token: "USDC",
              amount: 100,
              currency: destFiat,
              network: "base",
              side: "sell",
            }),
            fetchRate({
              token: "USDC",
              amount: 100,
              currency: sourceFiatCurrency,
              network: "base",
              side: "buy",
            }),
          ]);`,
    replacement: `          const quoteBothLegs = (usdc: number) =>
            Promise.all([
              fetchRate({
                token: "USDC",
                amount: usdc,
                currency: destFiat,
                network: "base",
                side: "sell",
              }),
              fetchRate({
                token: "USDC",
                amount: usdc,
                currency: sourceFiatCurrency,
                network: "base",
                side: "buy",
              }),
            ]);
          let quotedUsdc = 5;
          let [sellRateRes, buyRateRes] = await quoteBothLegs(quotedUsdc).catch(() => {
            quotedUsdc = 100;
            return quoteBothLegs(quotedUsdc);
          });
          const dollarBuyPrice = Number(buyRateRes.data) || 0;
          const usdcToQuote =
            dollarBuyPrice > 0
              ? Math.round((Number(amountSent) / dollarBuyPrice) * 100) / 100
              : 0;
          if (usdcToQuote > 0 && usdcToQuote !== quotedUsdc) {
            [sellRateRes, buyRateRes] = await quoteBothLegs(usdcToQuote);
          }`,
  },
  // ---------------------------------------------------------------------------
  // Tier 4 (business). docs/EIPAY_INTEGRATION.md §1.9. Their database already
  // allows tier 4; their limits table stops at 3. A wallet reaches tier 4 only
  // when staff set it, after checking the company by hand.
  // ---------------------------------------------------------------------------
  {
    what: 'tier 4 (business): default limit, never more than tier 3 unless configured',
    file: 'app/lib/kyc-tier-limits.ts',
    original: `  2: 1,
  3: 2,
};`,
    replacement: `  2: 1,
  3: 2,
  4: 2,
};`,
  },
  {
    what: 'tier 4 (business): limit read from NEXT_PUBLIC_KYC_TIER_4_MONTHLY, a number only',
    file: 'app/lib/kyc-tier-limits.ts',
    original: `      return parseTier3MonthlyLimit(process.env.NEXT_PUBLIC_KYC_TIER_3_MONTHLY);
    default:`,
    replacement: `      return parseTier3MonthlyLimit(process.env.NEXT_PUBLIC_KYC_TIER_3_MONTHLY);
    case 4:
      return {
        monthly: parseNonNegativeNumber(
          process.env.NEXT_PUBLIC_KYC_TIER_4_MONTHLY,
          DEFAULT_KYC_MONTHLY_LIMITS[4],
        ),
        unlimited: false,
      };
    default:`,
  },
  {
    what: 'tier 4 (business): included in the numeric limits record',
    file: 'app/lib/kyc-tier-limits.ts',
    original: `    3: getKycTierLimit(3).monthly,
  };`,
    replacement: `    3: getKycTierLimit(3).monthly,
    4: getKycTierLimit(4).monthly,
  };`,
  },
  {
    what: 'tier 4 (business): a tier the client knows',
    file: 'app/context/KYCContext.tsx',
    original: `export type KYCTierLevel = 0 | 1 | 2 | 3;

export interface KYCTier {
  level: 0 | 1 | 2 | 3;`,
    replacement: `export type KYCTierLevel = 0 | 1 | 2 | 3 | 4;

export interface KYCTier {
  level: KYCTierLevel;`,
  },
  {
    what: 'tier 4 (business): shown with its limit and what it requires',
    file: 'app/context/KYCContext.tsx',
    original: `    requirements: ["Address verification"],
  },
};`,
    replacement: `    requirements: ["Address verification"],
  },
  4: {
    level: 4,
    name: "Business",
    limits: { ...getKycTierLimit(4) },
    requirements: [
      "Company registration documents",
      "ID of a company director",
      "Review by our compliance team",
    ],
  },
};`,
  },
  {
    what: 'tier 4 (business): the browser no longer cuts a tier 4 account back to tier 3',
    // Found 15 Dec: an approved account still read "Tier 3" in its profile.
    // The server already applied tier 4; only the display was capped.
    file: 'app/context/KYCContext.tsx',
    original: `        const safeTier = Math.min(
          Math.max(Number(data.tier) || 0, 0),
          3,
        ) as KYCTierLevel;`,
    replacement: `        const safeTier = Math.min(
          Math.max(Number(data.tier) || 0, 0),
          4,
        ) as KYCTierLevel;`,
  },
  {
    what: 'tier 4 (business): the application route sits behind sign-in like the other KYC routes',
    file: 'middleware.ts',
    original: `    "/api/kyc/tier3-verify",
    "/api/phone/send-otp",`,
    replacement: `    "/api/kyc/tier3-verify",
    "/api/kyc/business",
    "/api/phone/send-otp",`,
  },
  {
    what: 'tier 4 (business): the profile imports the "Verify your business" card',
    file: 'app/components/ProfileView.tsx',
    original: `import TransactionLimitModal from "./TransactionLimitModal";`,
    replacement: `import TransactionLimitModal from "./TransactionLimitModal";
import BusinessVerificationCard from "./BusinessVerificationCard";`,
  },
  {
    what: 'tier 4 (business): tier 3 accounts are offered "Verify your business"',
    file: 'app/components/ProfileView.tsx',
    original: `            {/* Tier Information */}
            {Object.values(KYC_TIERS)`,
    replacement: `            {tier === 3 && <BusinessVerificationCard />}

            {/* Tier Information */}
            {Object.values(KYC_TIERS)`,
  },
  // ---------------------------------------------------------------------------
  // Tier 3: a second, automatic reading of the utility bill (16 Dec). The
  // upgrade stands; a doubted bill is flagged for staff and the user is given
  // a set time to send the right one, after which sending money is put on
  // hold. The logic is in files/app/lib/address-recheck.ts.
  // ---------------------------------------------------------------------------
  {
    what: 'tier 3 recheck: the address route imports the second reading',
    file: 'app/api/kyc/tier3-verify/route.ts',
    original: `import { createKycReporter, emitKycEvent } from "@/app/lib/kyc-telemetry";`,
    replacement: `import { createKycReporter, emitKycEvent } from "@/app/lib/kyc-telemetry";
import { reviewBillAfterUpgrade } from "@/app/lib/address-recheck";`,
  },
  {
    what: 'tier 3 recheck: once the upgrade is recorded, the bill is read in the background',
    file: 'app/api/kyc/tier3-verify/route.ts',
    original: `      tierTo: Math.max(currentTier, 3),
      statusCode: 200,
    });
`,
    replacement: `      tierTo: Math.max(currentTier, 3),
      statusCode: 200,
    });

    // Not awaited: the user's upgrade is not kept waiting, and a fault in the
    // reading changes nothing (the function never throws).
    void reviewBillAfterUpgrade({
      walletAddress,
      documentPath: path,
      bytes: buffer,
      contentType: mime,
      typed: {
        houseNumber: houseNumber?.trim() || null,
        streetAddress: streetAddress?.trim() || null,
        country: trimmedCountry,
      },
    });
`,
  },
  {
    what: 'transfer gate: the order route imports the check made before sending',
    file: 'app/api/v1/payment-orders/route.ts',
    original: `import { FALLBACK_FIAT_USD_RATES } from "@/app/lib/guest-kyc";`,
    replacement: `import { FALLBACK_FIAT_USD_RATES } from "@/app/lib/guest-kyc";
import { transferGate } from "@/app/lib/transfer-gate";`,
  },
  {
    what: 'transfer gate: a held or sanctions-matched account cannot create an order',
    file: 'app/api/v1/payment-orders/route.ts',
    original: `    trackApiRequest(request, "/api/v1/payment-orders", "POST", { wallet_address: walletAddress });
`,
    replacement: `    trackApiRequest(request, "/api/v1/payment-orders", "POST", { wallet_address: walletAddress });

    // Sanctions screening and any hold on the account (transfer-gate.ts).
    const gate = await transferGate(walletAddress);
    if (!gate.allowed) {
      return NextResponse.json(
        { success: false, error: gate.message, message: gate.message },
        { status: gate.status },
      );
    }
`,
  },
  {
    what: 'transfer gate: nor can it prepare a wallet payout',
    file: 'app/api/v1/payment-orders/message-hash/route.ts',
    original: `export const POST = withRateLimit(async (request: NextRequest) => {
  const result = await handleCreateMessageHash(request);`,
    replacement: `export const POST = withRateLimit(async (request: NextRequest) => {
  const gate = await transferGate(request.headers.get("x-wallet-address"));
  if (!gate.allowed) {
    return NextResponse.json(
      { success: false, error: gate.message, message: gate.message },
      { status: gate.status },
    );
  }
  const result = await handleCreateMessageHash(request);`,
  },
  {
    what: 'transfer gate: the wallet payout route imports the check',
    file: 'app/api/v1/payment-orders/message-hash/route.ts',
    original: `import { handleCreateMessageHash } from "@/app/lib/payment-order-message-hash";`,
    replacement: `import { handleCreateMessageHash } from "@/app/lib/payment-order-message-hash";
import { transferGate } from "@/app/lib/transfer-gate";`,
  },
  {
    what: 'tier 3 recheck: the replacement-bill route sits behind sign-in',
    file: 'middleware.ts',
    original: `    "/api/kyc/business",
    "/api/phone/send-otp",`,
    replacement: `    "/api/kyc/business",
    "/api/kyc/address-recheck",
    "/api/phone/send-otp",`,
  },
  {
    what: 'tier 3 recheck: the notice is part of every page',
    file: 'app/components/AppLayout.tsx',
    original: `import AutoTranslate from "./AutoTranslate";`,
    replacement: `import AutoTranslate from "./AutoTranslate";
import AddressRecheckNotice from "./AddressRecheckNotice";`,
  },
  {
    what: 'tier 3 recheck: the notice is drawn above the page for a flagged account',
    file: 'app/components/AppLayout.tsx',
    original: `          <PWAInstall />
          <MaintenanceNoticeModal />`,
    replacement: `          <PWAInstall />
          <AddressRecheckNotice />
          <MaintenanceNoticeModal />`,
  },
  // ---------------------------------------------------------------------------
  // BVN or NIN with a selfie, through Dojah (17 Dec): a second way to hold the
  // identity Paycrest requires of naira senders. The logic is in
  // files/app/api/kyc/dojah-id and files/app/lib/dojah-identity.ts.
  // ---------------------------------------------------------------------------
  {
    what: 'BVN/NIN (Dojah): the verification route sits behind sign-in',
    file: 'middleware.ts',
    original: `    "/api/kyc/address-recheck",
    "/api/phone/send-otp",`,
    replacement: `    "/api/kyc/address-recheck",
    "/api/kyc/dojah-id",
    "/api/phone/send-otp",`,
  },
  {
    what: 'BVN/NIN (Dojah): the profile imports the card',
    file: 'app/components/ProfileView.tsx',
    original: `import BusinessVerificationCard from "./BusinessVerificationCard";`,
    replacement: `import BusinessVerificationCard from "./BusinessVerificationCard";
import NairaIdentityCard from "./NairaIdentityCard";`,
  },
  {
    what: 'BVN/NIN (Dojah): the profile offers the card once the phone is verified',
    file: 'app/components/ProfileView.tsx',
    original: `            {tier === 3 && <BusinessVerificationCard />}
`,
    replacement: `            {tier >= 1 && <NairaIdentityCard />}
            {tier === 3 && <BusinessVerificationCard />}
`,
  },
  // ---------------------------------------------------------------------------
  // Privacy notice (18 Dec): names the providers now in use and says what the
  // sanctions screening and the automatic document reading do. Counsel has
  // not reviewed this wording.
  // ---------------------------------------------------------------------------
  {
    what: 'privacy policy (English): the providers we use, processing abroad, screening and records',
    file: 'app/components/PrivacyPolicy.tsx',
    original: `        understand its practices.
      </p>
`,
    replacement: `        understand its practices.
      </p>
      <p>7.4. Providers We Use</p>
      <p>
        To operate Eipay, COGEL currently shares the Personal Data described
        below with these providers, each only for the purpose stated:
        <br />
        Privy: sign-in and wallet. Your email address or phone number and
        wallet address.
        <br />
        Twilio and KudiSMS: sending the verification code to your phone. Your
        phone number.
        <br />
        Smile ID: verifying your identity document and face. Your document
        details, document images, and selfie.
        <br />
        Dojah: verifying a Nigerian BVN or NIN against your selfie, checking
        proof of address, and screening against sanctions and
        politically-exposed-person lists. Your BVN or NIN, selfie, utility
        bill, name, and date of birth.
        <br />
        Anthropic: automated reading of the utility bill or company
        registration document you upload, to compare it with your account.
        The document image.
        <br />
        Paycrest: carrying out your transfer. Your name, date of birth,
        identity document type and number, phone number where required, and
        the recipient's account details.
        <br />
        Supabase: hosting our database and the documents and selfies we keep
        as verification records.
      </p>
      <p>7.5. Processing Outside Your Country</p>
      <p>
        These providers and their own sub-processors may process Personal
        Data in countries other than the one you live in, including countries
        whose data protection laws differ from yours. Where the law requires
        it, COGEL relies on the safeguards that law provides for such
        transfers.
      </p>
      <p>7.6. Screening and Automated Checks</p>
      <p>
        Before a transfer, and periodically afterwards, COGEL screens
        identified users against sanctions and politically-exposed-person
        lists, as anti-money-laundering rules require. A match can delay or
        prevent a transfer while a member of our team reviews it. Uploaded
        documents are read automatically; if a document does not appear to
        match your account, we may ask you for another one within a stated
        time, and sending may be paused if it is not provided. You may ask
        for any such outcome to be reviewed by a person by contacting us.
      </p>
      <p>7.7. Verification Records</p>
      <p>
        COGEL keeps identity verification records, including selfies and
        uploaded documents, for as long as applicable anti-money-laundering
        and record-keeping laws require, and then deletes them.
      </p>
`,
  },
  {
    what: 'privacy policy (English): the date of the notice',
    file: 'app/components/PrivacyPolicy.tsx',
    original: `        Last updated: 18 October 2026`,
    replacement: `        Last updated: 18 December 2026`,
  },
  {
    what: 'privacy policy (French): the providers we use, processing abroad, screening and records',
    file: 'app/components/PrivacyPolicyFr.tsx',
    original: `        comprendre ses pratiques.
      </p>
`,
    replacement: `        comprendre ses pratiques.
      </p>
      <p>7.4. Prestataires auxquels nous faisons appel</p>
      <p>
        Pour exploiter Eipay, COGEL partage actuellement les Données
        personnelles décrites ci-dessous avec les prestataires suivants,
        chacun uniquement pour la finalité indiquée :
        <br />
        Privy : connexion et portefeuille. Votre adresse e-mail ou numéro de
        téléphone et l'adresse de votre portefeuille.
        <br />
        Twilio et KudiSMS : envoi du code de vérification sur votre
        téléphone. Votre numéro de téléphone.
        <br />
        Smile ID : vérification de votre pièce d'identité et de votre
        visage. Les informations et images de votre pièce et votre selfie.
        <br />
        Dojah : vérification d'un BVN ou NIN nigérian au regard de votre
        selfie, contrôle du justificatif de domicile et filtrage au regard
        des listes de sanctions et de personnes politiquement exposées.
        Votre BVN ou NIN, votre selfie, votre facture, votre nom et votre
        date de naissance.
        <br />
        Anthropic : lecture automatisée de la facture ou du document
        d'immatriculation de société que vous téléversez, afin de le
        comparer à votre compte. L'image du document.
        <br />
        Paycrest : exécution de votre transfert. Votre nom, votre date de
        naissance, le type et le numéro de votre pièce d'identité, votre
        numéro de téléphone lorsque cela est requis, et les coordonnées du
        compte du bénéficiaire.
        <br />
        Supabase : hébergement de notre base de données ainsi que des
        documents et selfies que nous conservons comme preuves de
        vérification.
      </p>
      <p>7.5. Traitement hors de votre pays</p>
      <p>
        Ces prestataires et leurs propres sous-traitants peuvent traiter des
        Données personnelles dans des pays autres que celui où vous résidez,
        y compris des pays dont la législation en matière de protection des
        données diffère de la vôtre. Lorsque la loi l'exige, COGEL s'appuie
        sur les garanties que cette loi prévoit pour de tels transferts.
      </p>
      <p>7.6. Filtrage et contrôles automatisés</p>
      <p>
        Avant un transfert, puis périodiquement, COGEL vérifie les
        utilisateurs identifiés au regard des listes de sanctions et de
        personnes politiquement exposées, comme l'exigent les règles de
        lutte contre le blanchiment. Une correspondance peut retarder ou
        empêcher un transfert le temps qu'un membre de notre équipe
        l'examine. Les documents téléversés sont lus automatiquement ; si un
        document ne semble pas correspondre à votre compte, nous pouvons
        vous en demander un autre dans un délai indiqué, et l'envoi peut
        être suspendu s'il n'est pas fourni. Vous pouvez demander qu'une
        telle décision soit réexaminée par une personne en nous contactant.
      </p>
      <p>7.7. Preuves de vérification</p>
      <p>
        COGEL conserve les preuves de vérification d'identité, y compris les
        selfies et les documents téléversés, aussi longtemps que l'exigent
        les lois applicables en matière de lutte contre le blanchiment et de
        conservation des documents, puis les supprime.
      </p>
`,
  },
  {
    what: 'privacy policy (French): the date of the notice',
    file: 'app/components/PrivacyPolicyFr.tsx',
    original: `        Dernière mise à jour : 18 octobre 2026`,
    replacement: `        Dernière mise à jour : 18 décembre 2026`,
  },
  // ---------------------------------------------------------------------------
  // The company's own eiPay logo (15 Dec), in place of the developers' mark.
  // The images are in files/public/brand and replace/.
  // ---------------------------------------------------------------------------
  {
    what: 'logo: the company logo wherever the site draws its mark or wordmark',
    file: 'app/components/ImageAssets.tsx',
    original: `interface CheckIconProps extends ImageProps {
  isActive?: boolean;
}

export const EipayLogoIcon = ({`,
    replacement: `interface CheckIconProps extends ImageProps {
  isActive?: boolean;
}

/* eslint-disable @next/next/no-img-element */
export const EipayLogoIcon = ({ className = "size-8" }: ImageProps) => (
  <img src="/brand/eipay-mark.png" alt="eiPay" className={\`\${className} object-contain\`} />
);

export const EipayLogo = ({ className = "h-9 w-auto" }: ImageProps) => (
  <img src="/brand/eipay-lockup.png" alt="eiPay" className={\`\${className} object-contain\`} />
);

export const EipayBetaLogo = ({ className = "h-9 w-auto" }: ImageProps) => (
  <span className={\`inline-flex items-center gap-2 \${className}\`}>
    <img src="/brand/eipay-lockup.png" alt="eiPay" className="h-full w-auto object-contain" />
    <span className="rounded-md bg-[#FF6B35]/15 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#FF6B35]">
      BETA
    </span>
  </span>
);
/* eslint-enable @next/next/no-img-element */

export const LegacyEipayLogoIcon = ({`,
  },
  {
    what: "logo: the developers' wordmark component kept under another name",
    file: 'app/components/ImageAssets.tsx',
    original: `export const EipayLogo = ({
  className = "h-9 w-auto",
  ...props
}: ImageProps & React.SVGProps<SVGSVGElement>) => {`,
    replacement: `export const LegacyEipayLogo = ({
  className = "h-9 w-auto",
  ...props
}: ImageProps & React.SVGProps<SVGSVGElement>) => {`,
  },
  {
    what: "logo: the developers' beta wordmark component kept under another name",
    file: 'app/components/ImageAssets.tsx',
    original: `export const EipayBetaLogo = ({
  className = "h-9 w-auto",
  ...props
}: ImageProps & React.SVGProps<SVGSVGElement>) => {`,
    replacement: `export const LegacyEipayBetaLogo = ({
  className = "h-9 w-auto",
  ...props
}: ImageProps & React.SVGProps<SVGSVGElement>) => {`,
  },
  {
    what: 'logo: sign-in window, light theme',
    file: 'app/lib/privy-config.ts',
    original: `    logo: "/logos/eipay/eipay-lockup-horizontal-light.svg",`,
    replacement: `    logo: "/brand/eipay-lockup.png", // light`,
  },
  {
    what: 'logo: sign-in window, dark theme',
    file: 'app/lib/privy-config.ts',
    original: `    logo: "/logos/eipay/eipay-lockup-horizontal-dark.svg",`,
    replacement: `    logo: "/brand/eipay-lockup.png", // dark`,
  },
  // ---------------------------------------------------------------------------
  // The company's fee on wallet payouts. docs/EIPAY_INTEGRATION.md §1.11.
  // Their code sent senderFee 0 to the zero address. The rate and the wallet
  // come from settings (files/app/lib/payout-fee.ts); unset, nothing changes.
  // ---------------------------------------------------------------------------
  {
    what: 'payout fee: the review screen imports the fee helper',
    file: 'app/pages/TransactionPreview.tsx',
    original: `import { useNetwork, useTokens } from "../context";
import config, { getDelegationContractAddress, isNtzsProviderEnabled } from "../lib/config";`,
    replacement: `import { useNetwork, useTokens } from "../context";
import { getPayoutFeeConfig, payoutFee, payoutFeeUnits } from "../lib/payout-fee";
import config, { getDelegationContractAddress, isNtzsProviderEnabled } from "../lib/config";`,
  },
  {
    what: 'payout fee: worked out once for the review screen',
    file: 'app/pages/TransactionPreview.tsx',
    original: `  // Rendered tsx info
  const renderedInfo = isRemit`,
    replacement: `  // The company's fee applies to a signed-in wallet payout on an EVM network,
  // the one path that goes through the gateway contract's createOrder.
  const payoutFeeAmount =
    !isRemit && !isOnramp && !isTronSelected && activeWallet?.address
      ? payoutFee(Number(amountSent) || 0)
      : 0;

  // Rendered tsx info
  const renderedInfo = isRemit`,
  },
  {
    what: 'payout fee: shown as its own line, with the total that leaves the wallet',
    file: 'app/pages/TransactionPreview.tsx',
    original: `    : {
      amount: \`\${formatNumberWithCommas(amountSent ?? 0)} \${token}\`,
      totalValue: \`\${formatCurrency(amountReceived ?? 0, currency, \`en-\${currency.slice(0, 2)}\`)}\`,`,
    replacement: `    : {
      amount: \`\${formatNumberWithCommas(amountSent ?? 0)} \${token}\`,
      ...(payoutFeeAmount > 0 && {
        fee: \`\${formatNumberWithCommas(payoutFeeAmount)} \${token}\`,
        total: \`\${formatNumberWithCommas(Math.round(((Number(amountSent) || 0) + payoutFeeAmount) * 1e6) / 1e6)} \${token}\`,
      }),
      totalValue: \`\${formatCurrency(amountReceived ?? 0, currency, \`en-\${currency.slice(0, 2)}\`)}\`,`,
  },
  {
    what: 'payout fee: sent to the gateway with the company wallet as recipient',
    file: 'app/pages/TransactionPreview.tsx',
    original: `    const params = {
      token: tokenAddress,
      amount: parseUnits(amountSent.toString(), tokenDecimals ?? 18),
      rate: packRate(rate),
      senderFeeRecipient: zeroAddress,
      senderFee: BigInt(0),`,
    replacement: `    const orderAmount = parseUnits(amountSent.toString(), tokenDecimals ?? 18);
    const feeConfig = getPayoutFeeConfig();
    const orderFee = feeConfig ? payoutFeeUnits(orderAmount) : BigInt(0);
    const params = {
      token: tokenAddress,
      amount: orderAmount,
      rate: packRate(rate),
      senderFeeRecipient: orderFee > BigInt(0) && feeConfig ? feeConfig.recipient : zeroAddress,
      senderFee: orderFee,`,
  },
  {
    what: 'payout fee: the balance must cover the amount and the fee',
    file: 'app/pages/TransactionPreview.tsx',
    original: `    if (amountSent > balance) {
      toast.warning("Low balance. Fund your wallet.", {
        description: \`Insufficient funds. You need \${formatNumberWithCommas(amountSent)} \${token}.\`,
      });`,
    replacement: `    if (amountSent + payoutFeeAmount > balance) {
      toast.warning("Low balance. Fund your wallet.", {
        description: \`Insufficient funds. You need \${formatNumberWithCommas(Math.round((amountSent + payoutFeeAmount) * 1e6) / 1e6)} \${token}\${payoutFeeAmount > 0 ? ", fee included" : ""}.\`,
      });`,
  },
  {
    what: 'payout fee: the form imports the fee helper',
    file: 'app/pages/TransactionForm.tsx',
    original: `import { kycUsdNotionalForLimitCheck } from "@/app/lib/guest-kyc";`,
    replacement: `import { kycUsdNotionalForLimitCheck } from "@/app/lib/guest-kyc";
import { payoutFee } from "@/app/lib/payout-fee";`,
  },
  {
    what: 'payout fee: the form counts the fee when it checks the balance',
    file: 'app/pages/TransactionForm.tsx',
    original: `  const totalRequired = Number(amountSent) || 0;`,
    replacement: `  const totalRequired =
    (Number(amountSent) || 0) +
    (currentFlow.flow === "offramp" && isWalletConnected
      ? payoutFee(Number(amountSent) || 0)
      : 0);`,
  },
  // ---------------------------------------------------------------------------
  // Several saved bank accounts per user and currency.
  // docs/EIPAY_INTEGRATION.md §1.12. Needs sql/refund_accounts_multiple.sql.
  // ---------------------------------------------------------------------------
  {
    what: 'bank accounts: the handlers import the multi-account helpers',
    file: 'app/lib/refund-account-api.ts',
    original: `import { resolveInstitutionForCurrency } from "@/app/lib/refund-account-institutions";`,
    replacement: `import { resolveInstitutionForCurrency } from "@/app/lib/refund-account-institutions";
import {
  listRefundAccounts,
  mapRefundAccount,
  refundAccountLimitReached,
  saveRefundAccountRow,
  MAX_REFUND_ACCOUNTS_PER_CURRENCY,
} from "@/app/lib/refund-accounts";`,
  },
  {
    what: 'bank accounts: reading returns the default account, not "the" account',
    file: 'app/lib/refund-account-api.ts',
    original: `    const { data, error } = await supabaseAdmin
      .from("refund_accounts")
      .select("*")
      .eq("normalized_wallet_address", walletAddress)
      .eq("currency", currency)
      .maybeSingle();

    if (error) {
      console.error("Supabase refund_accounts GET:", error);
      throw error;
    }`,
    replacement: `    const accountRows = await listRefundAccounts(walletAddress, currency);
    const data = accountRows[0] ?? null;`,
  },
  {
    what: 'bank accounts: reading also lists every saved account',
    file: 'app/lib/refund-account-api.ts',
    original: `    return { status: 200, body: { success: true, data: mapRow(data) } };
  } catch (error) {
    console.error("Error fetching refund account:", error);`,
    replacement: `    return {
      status: 200,
      body: { success: true, data: mapRow(data), accounts: accountRows.map(mapRefundAccount) },
    };
  } catch (error) {
    console.error("Error fetching refund account:", error);`,
  },
  {
    what: 'bank accounts: saving adds an account and makes it the default',
    file: 'app/lib/refund-account-api.ts',
    original: `    const { data, error } = await supabaseAdmin
      .from("refund_accounts")
      .upsert(
        {
          wallet_address: walletAddress,
          normalized_wallet_address: walletAddress,
          currency,
          institution,
          institution_code: institutionCode,
          account_identifier: accountIdentifier,
          account_name: accountName,
        },
        { onConflict: "normalized_wallet_address,currency" },
      )
      .select()
      .single();`,
    replacement: `    if (
      await refundAccountLimitReached(walletAddress, currency, institutionCode, accountIdentifier)
    ) {
      return {
        status: 409,
        body: {
          success: false,
          error: \`You can save up to \${MAX_REFUND_ACCOUNTS_PER_CURRENCY} accounts per currency. Remove one to add another.\`,
        },
      };
    }

    const { data, error } = await saveRefundAccountRow({
      wallet_address: walletAddress,
      normalized_wallet_address: walletAddress,
      currency,
      institution,
      institution_code: institutionCode,
      account_identifier: accountIdentifier,
      account_name: accountName,
    });`,
  },
  {
    what: 'bank accounts: the switch and remove route sits behind sign-in',
    file: 'middleware.ts',
    original: `    "/api/v1/refund-account",
    "/api/v1/payment-orders",`,
    replacement: `    "/api/v1/refund-account",
    "/api/v1/refund-account/:path*",
    "/api/v1/payment-orders",`,
  },
  {
    what: 'bank accounts: the review screen imports the switcher',
    file: 'app/pages/TransactionPreview.tsx',
    original: `import { getPayoutFeeConfig, payoutFee, payoutFeeUnits } from "../lib/payout-fee";`,
    replacement: `import { getPayoutFeeConfig, payoutFee, payoutFeeUnits } from "../lib/payout-fee";
import RefundAccountSwitcher from "../components/RefundAccountSwitcher";`,
  },
  {
    what: 'bank accounts: the review screen lists the other saved accounts',
    file: 'app/pages/TransactionPreview.tsx',
    original: `                  <IoAdd className="size-5" />
                )}
              </span>
            </button>
          </div>`,
    replacement: `                  <IoAdd className="size-5" />
                )}
              </span>
            </button>
            {refundCurrency && (
              <RefundAccountSwitcher
                currency={refundCurrency}
                current={refundAccount}
                getAccessToken={async () =>
                  (await resolveAuth({ interactive: false })).accessToken ?? null
                }
                onChange={(account) => setRefundAccount(account)}
                onAddAnother={() => {
                  setRefundAccountAddNew(true);
                  setRefundAccountModalOpen(true);
                }}
              />
            )}
          </div>`,
  },
  {
    what: 'bank accounts: "add another" opens the form empty',
    file: 'app/pages/TransactionPreview.tsx',
    original: `            isOpen={refundAccountModalOpen}
            onClose={() => setRefundAccountModalOpen(false)}`,
    replacement: `            isOpen={refundAccountModalOpen}
            onClose={() => {
              setRefundAccountModalOpen(false);
              setRefundAccountAddNew(false);
            }}`,
  },
  {
    what: 'bank accounts: the form starts empty when adding another',
    file: 'app/pages/TransactionPreview.tsx',
    original: `            currency={refundCurrency}
            initial={refundAccount}`,
    replacement: `            currency={refundCurrency}
            initial={refundAccountAddNew ? null : refundAccount}`,
  },
  {
    what: 'bank accounts: state for "add another"',
    file: 'app/pages/TransactionPreview.tsx',
    original: `  const [refundAccount, setRefundAccount] = useState<RefundAccountDetails | null>(`,
    replacement: `  const [refundAccountAddNew, setRefundAccountAddNew] = useState(false);
  const [refundAccount, setRefundAccount] = useState<RefundAccountDetails | null>(`,
  },
  {
    // Paycrest refuses some orders with only "Failed to validate payload".
    // Record its full answer and the shape of what was sent (key names and
    // value types only, never the values) so the fault can be read from the
    // server log.
    file: 'app/api/v1/payment-orders/route.ts',
    original: `    const responseTime = Date.now() - startTime;
    trackApiResponse("/api/v1/payment-orders", "POST", status, responseTime, {`,
    replacement: `    if (status >= 400) {
      const shapeOf = (v: unknown): unknown =>
        Array.isArray(v)
          ? v.map(shapeOf)
          : v && typeof v === "object"
            ? Object.fromEntries(
                Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, shapeOf(x)]),
              )
            : typeof v === "string"
              ? "string(" + v.length + ")"
              : typeof v;
      console.error(
        "[payment-orders] aggregator refused the order",
        JSON.stringify({
          status,
          answer: JSON.stringify(data ?? null).slice(0, 1000),
          sent: shapeOf(body),
        }),
      );
    }

    const responseTime = Date.now() - startTime;
    trackApiResponse("/api/v1/payment-orders", "POST", status, responseTime, {`,
  },
  {
    what: "transfer: show the app's own reason for refusing an order, not 'status code 422'",
    // 15 Dec: Confirm answered "Request failed with status code 422". eipay's
    // order route explains its refusals in an "error" field ("The refund
    // account name doesn't match your verified identity…"), but this screen
    // read only "message", which is where Paycrest puts its own. Paycrest's
    // field-by-field reasons are appended too.
    file: 'app/pages/TransactionPreview.tsx',
    original: `          const data = e.response?.data as { message?: string } | undefined;
          msg = data?.message || e.message;
        } else {
          const error = e as BaseError;
          msg = error.shortMessage || error.message;
        }
        setErrorMessage(msg);
        setErrorCount((prevCount: number) => prevCount + 1);
      } finally {
        setIsConfirming(false);
      }
      return;
    }

    if (isGuest) {`,
    replacement: `          const data = e.response?.data as
            | { message?: unknown; error?: unknown; data?: unknown }
            | undefined;
          // Paycrest's "Failed to validate payload" names the field at fault
          // in data: [{ field, message }]. Without it the user cannot act.
          const faultText = (d: unknown) => {
            const f = (d ?? {}) as { field?: unknown; message?: unknown };
            return typeof f.message === "string"
              ? f.message
              : typeof f.field === "string"
                ? f.field
                : "";
          };
          const fieldFaults = Array.isArray(data?.data)
            ? data.data.map(faultText).filter(Boolean).join("; ")
            : typeof data?.data === "string"
              ? data.data
              : faultText(data?.data);
          const base =
            (typeof data?.message === "string" && data.message) ||
            (typeof data?.error === "string" && data.error) ||
            e.message;
          // Paycrest only accepts naira from a sender verified by BVN or NIN.
          msg = /needs the BVN or the NIN/i.test(fieldFaults)
            ? "To send naira, your identity must be verified with your BVN or NIN. A passport or other document is not accepted for naira transfers."
            : fieldFaults
              ? base + ": " + fieldFaults.slice(0, 200)
              : base;
        } else {
          const error = e as BaseError;
          msg = error.shortMessage || error.message;
        }
        setErrorMessage(msg);
        setErrorCount((prevCount: number) => prevCount + 1);
      } finally {
        setIsConfirming(false);
      }
      return;
    }

    if (isGuest) {`,
  },
];

let applied = 0;
let already = 0;
for (const c of changes) {
  const text = readFileSync(c.file, 'utf8');
  const has = (s) => s !== '' && text.includes(s);
  // The replacement is looked for first: several of them contain the block
  // they replace, and would otherwise be applied a second time.
  if (has(c.replacement)) {
    console.log(`eipay patch: already fixed — ${c.what}`);
    already++;
  } else if (has(c.original)) {
    if (text.split(c.original).length !== 2) {
      console.error(
        `eipay patch: ${c.file} has the original block more than once — review it — ${c.what}`,
      );
      process.exit(1);
    }
    writeFileSync(
      c.file,
      text.replace(c.original, () => c.replacement),
    );
    console.log(`eipay patch: applied — ${c.what}`);
    applied++;
  } else if (c.replacement === '') {
    // A removal whose block is gone: done upstream, or the code moved. The
    // first is fine; the second is caught by the review of their changes.
    console.log(`eipay patch: block already absent — ${c.what}`);
    already++;
  } else {
    console.error(
      `eipay patch: ${c.file} no longer has the block this change expects — review it — ${c.what}`,
    );
    process.exit(1);
  }
}
console.log(`eipay patches: ${applied} applied, ${already} already in place`);
