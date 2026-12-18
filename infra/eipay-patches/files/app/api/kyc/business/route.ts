/**
 * Tier 4 (business) application by the account holder.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 *
 * GET  → the account's latest application, if any.
 * POST → a new application: company details and the registration certificate.
 *
 * Nothing here raises a tier. Staff decide, through
 * /api/internal/kyc/business.
 */
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase';
import { rateLimit } from '@/app/lib/rate-limit';
import {
  BUSINESS_PREREQUISITE_TIER,
  BUSINESS_TABLE,
  BUSINESS_TIER,
  MAX_BUSINESS_APPLICATIONS,
  MAX_BUSINESS_FILE_BYTES,
  cleanText,
  sniffDocumentType,
} from '@/app/lib/business-verification';

const KYC_BUCKET = process.env.KYC_DOCUMENTS_BUCKET || 'kyc-documents';

const fail = (status: number, error: string) =>
  NextResponse.json({ success: false, error }, { status });

// Outcome only: no company name, number or document path goes to the log.
const note = (outcome: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ feature: 'kyc', step: 'business_application', outcome, ...extra }));

export async function GET(request: NextRequest) {
  const walletAddress = request.headers.get('x-wallet-address');
  if (!walletAddress) return fail(401, 'Unauthorized');

  const { data, error } = await supabaseAdmin
    .from(BUSINESS_TABLE)
    .select('id, legal_name, status, submitted_at, reviewed_at, review_note')
    .eq('wallet_address', walletAddress)
    .order('submitted_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    note('error', { stage: 'read', code: error.code });
    return fail(500, "We couldn't load your business verification. Please try again.");
  }
  return NextResponse.json({
    success: true,
    data: data
      ? {
          id: data.id,
          legalName: data.legal_name,
          status: data.status,
          submittedAt: data.submitted_at,
          reviewedAt: data.reviewed_at,
          // Staff's reason is shown to the applicant only for a refusal.
          reviewNote: data.status === 'rejected' ? data.review_note : null,
        }
      : null,
  });
}

export async function POST(request: NextRequest) {
  const limited = await rateLimit(request);
  if (!limited.success) return fail(429, 'Too many requests. Please try again later.');

  const walletAddress = request.headers.get('x-wallet-address');
  if (!walletAddress) return fail(401, 'Unauthorized');

  try {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return fail(400, 'The form could not be read. Please try again.');
    }

    const legalName = cleanText(form.get('legalName'), 2, 200);
    const registrationNumber = cleanText(form.get('registrationNumber'), 3, 60);
    const directorName = cleanText(form.get('directorName'), 2, 200);
    const countryRaw = cleanText(form.get('country'), 2, 2);
    const country =
      countryRaw && /^[A-Za-z]{2}$/.test(countryRaw) ? countryRaw.toUpperCase() : null;
    const file = form.get('file');

    if (!legalName) return fail(400, "Enter the company's registered name.");
    if (!registrationNumber) return fail(400, "Enter the company's registration number.");
    if (!country) return fail(400, 'Choose the country where the company is registered.');
    if (!directorName) return fail(400, 'Enter the full name of a company director.');
    if (!(file instanceof File) || file.size === 0) {
      return fail(400, "Attach the company's registration certificate.");
    }
    if (file.size > MAX_BUSINESS_FILE_BYTES) {
      return fail(400, 'The certificate must be 5 MB or smaller.');
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const kind = sniffDocumentType(buffer);
    if (!kind) {
      return fail(400, 'The certificate must be a PDF, JPEG, PNG or WebP file.');
    }

    const { data: profile, error: profileError } = await supabaseAdmin
      .from('user_kyc_profiles')
      .select('tier')
      .eq('wallet_address', walletAddress)
      .maybeSingle();
    if (profileError) {
      note('error', { stage: 'profile_read', code: profileError.code });
      return fail(500, 'Something went wrong on our side. Please try again.');
    }
    const tier = Number(profile?.tier ?? 0);
    if (tier >= BUSINESS_TIER) {
      return fail(409, 'This account is already verified as a business.');
    }
    if (tier < BUSINESS_PREREQUISITE_TIER) {
      note('rejected', { reason: 'tier_prerequisite_missing', tier_from: tier });
      return fail(403, 'Complete address verification (Tier 3) before verifying a business.');
    }

    const { data: earlier, error: earlierError } = await supabaseAdmin
      .from(BUSINESS_TABLE)
      .select('status')
      .eq('wallet_address', walletAddress);
    if (earlierError) {
      note('error', { stage: 'history_read', code: earlierError.code });
      return fail(500, 'Something went wrong on our side. Please try again.');
    }
    const history = earlier ?? [];
    if (history.some((r) => r.status === 'pending')) {
      return fail(409, 'Your business verification is already under review.');
    }
    if (history.length >= MAX_BUSINESS_APPLICATIONS) {
      note('rejected', { reason: 'too_many_applications' });
      return fail(
        429,
        'You have reached the number of applications allowed. Please contact support.',
      );
    }

    const path = `business/${walletAddress}/${Date.now()}-${crypto.randomUUID()}.${kind.ext}`;
    const { error: uploadError } = await supabaseAdmin.storage
      .from(KYC_BUCKET)
      .upload(path, buffer, { contentType: kind.contentType, upsert: false });
    if (uploadError) {
      note('error', { stage: 'document_upload' });
      return fail(500, "We couldn't save your certificate. Please try again in a few minutes.");
    }

    const { data: created, error: insertError } = await supabaseAdmin
      .from(BUSINESS_TABLE)
      .insert({
        wallet_address: walletAddress,
        legal_name: legalName,
        registration_number: registrationNumber,
        country,
        director_name: directorName,
        document_path: path,
      })
      .select('id, status, submitted_at')
      .single();

    if (insertError || !created) {
      await supabaseAdmin.storage.from(KYC_BUCKET).remove([path]);
      // 23505: the one-pending-per-account index, when two submissions race.
      if (insertError?.code === '23505') {
        return fail(409, 'Your business verification is already under review.');
      }
      note('error', { stage: 'insert', code: insertError?.code });
      return fail(500, "We couldn't save your application. Please try again in a few minutes.");
    }

    note('submitted', { id: created.id, country });
    return NextResponse.json(
      {
        success: true,
        data: { id: created.id, status: created.status, submittedAt: created.submitted_at },
      },
      { status: 201 },
    );
  } catch {
    note('error', { stage: 'unexpected' });
    return fail(500, 'Something went wrong on our side. Please try again.');
  }
}
