/**
 * Identity verification with a Nigerian BVN or NIN and a selfie (Dojah).
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 *
 * Paycrest accepts only a BVN or NIN from people sending naira. This is a
 * second way to hold one, beside Smile ID:
 *   tier 1            → verified here, the account becomes tier 2
 *   tier 2 or higher  → the BVN or NIN replaces the document on record (for
 *                       example a passport); the tier does not change, and
 *                       the register's name must be the name already verified
 *
 * GET  → whether the card should be offered to this account.
 * POST { idType: "BVN" | "NIN", idNumber, selfie (base64 JPEG/PNG), consent: true }
 */
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase';
import { rateLimit } from '@/app/lib/rate-limit';
import { sniffDocumentType } from '@/app/lib/business-verification';
import { samePersonName } from '@/app/lib/person-name';
import {
  DojahError,
  checkLiveness,
  dojahIdentityConfigured,
  dojahIsSandbox,
  livenessRequired,
  verifyNigerianId,
  type NigerianIdType,
} from '@/app/lib/dojah-identity';

const KYC_BUCKET = process.env.KYC_DOCUMENTS_BUCKET || 'kyc-documents';
const MAX_ATTEMPTS = 5;
const MAX_SELFIE_BYTES = 3 * 1024 * 1024;
const COUNTRY = 'NG';

const fail = (status: number, error: string) =>
  NextResponse.json({ success: false, error }, { status });

// Outcome only: never the number, the name or the picture.
const note = (outcome: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ feature: 'kyc', step: 'dojah_id', outcome, ...extra }));

const isNigerianNumberId = (t: unknown) =>
  typeof t === 'string' && ['BVN', 'NIN', 'NIN_V2', 'NIN_SLIP'].includes(t.toUpperCase());

export async function GET(request: NextRequest) {
  const walletAddress = request.headers.get('x-wallet-address');
  if (!walletAddress) return fail(401, 'Unauthorized');
  const { data } = await supabaseAdmin
    .from('user_kyc_profiles')
    .select('tier, id_type')
    .eq('wallet_address', walletAddress)
    .maybeSingle();
  const tier = Number(data?.tier ?? 0);
  const held = isNigerianNumberId(data?.id_type) && tier >= 2;
  return NextResponse.json({
    success: true,
    data: {
      // Offered once the phone is verified, until a BVN or NIN is on record.
      offer: dojahIdentityConfigured() && tier >= 1 && !held,
      tier,
      held,
    },
  });
}

export async function POST(request: NextRequest) {
  const limited = await rateLimit(request);
  if (!limited.success) return fail(429, 'Too many requests. Please try again later.');

  const walletAddress = request.headers.get('x-wallet-address');
  if (!walletAddress) return fail(401, 'Unauthorized');
  if (!dojahIdentityConfigured()) {
    return fail(503, 'This verification is not available yet. Please try again later.');
  }

  let attemptTaken: number | null = null;
  const giveTryBack = async () => {
    if (attemptTaken === null) return;
    await supabaseAdmin
      .from('user_kyc_profiles')
      .update({ attempts: Math.max(0, attemptTaken - 1) })
      .eq('wallet_address', walletAddress);
  };

  try {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return fail(400, 'The form could not be read. Please try again.');
    }

    const idType = (
      typeof body.idType === 'string' ? body.idType.toUpperCase() : ''
    ) as NigerianIdType;
    const idNumber = typeof body.idNumber === 'string' ? body.idNumber.replace(/\s+/g, '') : '';
    const selfieRaw = typeof body.selfie === 'string' ? body.selfie : '';
    if (idType !== 'BVN' && idType !== 'NIN') return fail(400, 'Choose BVN or NIN.');
    if (!/^\d{11}$/.test(idNumber)) return fail(400, `Enter your 11-digit ${idType}.`);
    if (body.consent !== true) {
      return fail(400, 'Please confirm that we may check your details with the register.');
    }
    const selfie = selfieRaw.replace(/^data:image\/[a-z+]+;base64,/i, '').replace(/\s+/g, '');
    if (!selfie || !/^[A-Za-z0-9+/]+=*$/.test(selfie))
      return fail(400, 'Take a selfie to continue.');
    const selfieBytes = Buffer.from(selfie, 'base64');
    if (selfieBytes.length > MAX_SELFIE_BYTES)
      return fail(400, 'The selfie is too large. Please retake it.');
    const kind = sniffDocumentType(selfieBytes);
    if (!kind || kind.ext === 'pdf') return fail(400, 'The selfie must be a JPEG or PNG picture.');

    const { data: profile, error: profileError } = await supabaseAdmin
      .from('user_kyc_profiles')
      .select('tier, platform, full_name, id_type, is_injected_wallet')
      .eq('wallet_address', walletAddress)
      .maybeSingle();
    if (profileError) {
      note('error', { stage: 'profile_read', code: profileError.code });
      return fail(500, 'Something went wrong on our side. Please try again.');
    }
    const tierFrom = Number(profile?.tier ?? 0);
    if (!profile || tierFrom < 1) {
      return fail(403, 'Verify your phone number first.');
    }
    if (tierFrom >= 2 && isNigerianNumberId(profile.id_type)) {
      return fail(409, 'A BVN or NIN is already verified on this account.');
    }

    const { data: attempt, error: attemptError } = await supabaseAdmin.rpc(
      'increment_kyc_attempts',
      {
        p_wallet_address: walletAddress,
        p_max_attempts: MAX_ATTEMPTS,
      },
    );
    if (attemptError || attempt === -1) {
      note('error', { stage: 'attempt_counter', code: attemptError?.code });
      return fail(500, 'Something went wrong on our side. Please try again.');
    }
    if (attempt === -2) {
      note('rejected', { reason: 'attempts_exhausted', id_type: idType });
      return fail(429, 'You have used all your verification attempts. Please contact support.');
    }
    attemptTaken = Number(attempt);

    if (livenessRequired() && !(await checkLiveness(selfie))) {
      note('rejected', { reason: 'liveness_failed', id_type: idType, attempt: attemptTaken });
      return fail(
        400,
        'We could not confirm a live face. Retake the selfie in good light, facing the camera, without a hat or glasses.',
      );
    }

    const result = await verifyNigerianId(idType, idNumber, selfie);
    if (!result.match) {
      note('rejected', { reason: 'selfie_mismatch', id_type: idType, attempt: attemptTaken });
      return fail(
        400,
        `Your selfie did not match the photo held for this ${idType}. Check the number and retake the selfie in good light.`,
      );
    }

    const sandbox = dojahIsSandbox();
    // An account already verified with another document keeps its person: the
    // register must name the same one. (The sandbox's people are invented.)
    if (!sandbox && tierFrom >= 2 && profile.full_name) {
      if (!result.fullName || !samePersonName(result.fullName, profile.full_name as string)) {
        note('rejected', { reason: 'name_mismatch', id_type: idType, attempt: attemptTaken });
        return fail(
          409,
          `The name held for this ${idType} is not the name already verified on your account. Please contact support.`,
        );
      }
    }

    const isInjected = profile.is_injected_wallet === true;
    if (!isInjected) {
      const { data: owner, error: ownerError } = await supabaseAdmin
        .from('user_kyc_profiles')
        .select('wallet_address')
        .eq('id_country', COUNTRY)
        .eq('id_type', idType)
        .eq('id_number', idNumber)
        .gte('tier', 2)
        .eq('is_injected_wallet', false)
        .neq('wallet_address', walletAddress)
        .limit(1)
        .maybeSingle();
      if (ownerError) {
        await giveTryBack();
        note('error', { stage: 'duplicate_id_check', code: ownerError.code });
        return fail(500, 'Something went wrong on our side. Please try again.');
      }
      if (owner) {
        note('rejected', { reason: 'duplicate_id_document', id_type: idType });
        return fail(
          409,
          `This ${idType} is already verified on another account. Please contact support if you believe this is an error.`,
        );
      }
    }

    // The selfie is kept as the record of who was verified.
    const selfiePath = `tier2/${walletAddress}/dojah-${Date.now()}-${crypto.randomUUID()}.${kind.ext}`;
    const { error: uploadError } = await supabaseAdmin.storage
      .from(KYC_BUCKET)
      .upload(selfiePath, selfieBytes, { contentType: kind.contentType, upsert: false });
    if (uploadError) note('error', { stage: 'selfie_store' });

    const platform = Array.isArray(profile.platform) ? profile.platform : [];
    const tierTo = Math.max(tierFrom, 2);
    const { data: updated, error: updateError } = await supabaseAdmin
      .from('user_kyc_profiles')
      .update({
        id_type: idType,
        id_number: idNumber,
        id_country: COUNTRY,
        ...(!sandbox && result.fullName ? { full_name: result.fullName } : {}),
        ...(!sandbox && result.dateOfBirth ? { date_of_birth: result.dateOfBirth } : {}),
        platform: [
          ...platform.filter((p: { type: string }) => p.type !== 'id'),
          {
            type: 'id',
            identifier: 'dojah',
            verified: true,
            ...(uploadError ? {} : { reference: selfiePath }),
          },
        ],
        verified: true,
        verified_at: new Date().toISOString(),
        tier: tierTo,
        attempts: 0,
      })
      .eq('wallet_address', walletAddress)
      .select('wallet_address');

    if (updateError || !updated || updated.length === 0) {
      if (!uploadError) await supabaseAdmin.storage.from(KYC_BUCKET).remove([selfiePath]);
      if (updateError?.code === '23505') {
        note('rejected', { reason: 'duplicate_id_document', id_type: idType });
        return fail(
          409,
          `This ${idType} is already verified on another account. Please contact support if you believe this is an error.`,
        );
      }
      await giveTryBack();
      note('error', { stage: 'profile_update', code: updateError?.code });
      return fail(
        500,
        "We verified you but couldn't save it. Please try again; this try was not counted.",
      );
    }

    note('success', { id_type: idType, tier_from: tierFrom, tier_to: tierTo, sandbox });
    return NextResponse.json({ success: true, data: { tier: tierTo, idType } });
  } catch (error) {
    if (error instanceof DojahError) {
      if (error.kind === 'rejected') {
        // Dojah refused the request itself: usually a number the register does not know.
        note('rejected', { reason: 'provider_rejected', status: error.status });
        return fail(400, 'This number could not be found. Check it and try again.');
      }
      await giveTryBack();
      note('error', { stage: 'provider', reason: error.kind, status: error.status });
      return fail(
        503,
        'The verification service is not answering right now. Please try again in a few minutes; this try was not counted.',
      );
    }
    await giveTryBack();
    note('error', { stage: 'unexpected' });
    return fail(500, 'Something went wrong on our side. Please try again.');
  }
}
