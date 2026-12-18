/**
 * Tier 4 (business) review by staff.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 *
 * Every call needs the server's INTERNAL_API_KEY in x-internal-auth; it is
 * used from the server itself by infra/scripts/eipay-business.sh.
 *
 * GET  ?status=pending|approved|rejected → applications, each with a link to
 *      its certificate that works for one hour.
 * POST { id, decision: "approve" | "reject", reviewer, note } → the decision,
 *      recorded with who made it and when. Approval raises the account from
 *      tier 3 to tier 4 and nothing else.
 */
import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase';
import { checkBusinessCertificate, type DocumentCheck } from '@/app/lib/document-check';
import { screenCompany } from '@/app/lib/sanctions-screening';
import {
  BUSINESS_PREREQUISITE_TIER,
  BUSINESS_TABLE,
  BUSINESS_TIER,
  cleanText,
  type BusinessApplicationRow,
} from '@/app/lib/business-verification';

const KYC_BUCKET = process.env.KYC_DOCUMENTS_BUCKET || 'kyc-documents';
const SIGNED_URL_EXPIRY_SEC = 3600;
const STATUSES = ['pending', 'approved', 'rejected'] as const;

const fail = (status: number, error: string) =>
  NextResponse.json({ success: false, error }, { status });

function isStaff(request: NextRequest): boolean {
  const given = request.headers.get('x-internal-auth') ?? '';
  const expected = process.env.INTERNAL_API_KEY ?? '';
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const note = (outcome: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ feature: 'kyc', step: 'business_review', outcome, ...extra }));

export async function GET(request: NextRequest) {
  if (!isStaff(request)) return fail(401, 'Unauthorized');

  const wanted = request.nextUrl.searchParams.get('status') ?? 'pending';
  if (!(STATUSES as readonly string[]).includes(wanted)) {
    return fail(400, 'status must be pending, approved or rejected');
  }

  const { data, error } = await supabaseAdmin
    .from(BUSINESS_TABLE)
    .select('*')
    .eq('status', wanted)
    .order('submitted_at', { ascending: true })
    .limit(100);
  if (error) return fail(500, `Could not read applications (${error.code ?? 'unknown'}).`);

  const rows = (data ?? []) as BusinessApplicationRow[];

  // Who verified each account by ID and live selfie (tier 2), so the reviewer
  // can see whether the director named is that person.
  const wallets = [...new Set(rows.map((r) => r.wallet_address))];
  const holders = new Map<
    string,
    {
      full_name: string | null;
      id_type: string | null;
      id_country: string | null;
      tier: number | null;
    }
  >();
  if (wallets.length) {
    const { data: profiles } = await supabaseAdmin
      .from('user_kyc_profiles')
      .select('wallet_address, full_name, id_type, id_country, tier')
      .in('wallet_address', wallets);
    for (const p of profiles ?? []) holders.set(p.wallet_address, p);
  }
  const sameName = (a: string | null | undefined, b: string) => {
    const words = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^\p{L}\s]/gu, ' ')
        .split(/\s+/)
        .filter(Boolean)
        .sort()
        .join(' ');
    return !!a && words(a) === words(b);
  };
  // A pending application's certificate is read once, the first time staff
  // list it, and the result kept with the application. Any failure leaves the
  // review exactly as it was without the reader.
  const readCertificate = async (
    row: BusinessApplicationRow & { document_check?: DocumentCheck | null },
  ): Promise<DocumentCheck | null> => {
    if (row.document_check) return row.document_check;
    if (row.status !== 'pending') return null;
    try {
      const { data: blob, error: downloadError } = await supabaseAdmin.storage
        .from(KYC_BUCKET)
        .download(row.document_path);
      if (downloadError || !blob) return null;
      const ext = row.document_path.split('.').pop() ?? '';
      const contentType =
        { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[ext] ??
        'application/pdf';
      const result = await checkBusinessCertificate(
        { bytes: Buffer.from(await blob.arrayBuffer()), contentType },
        {
          legalName: row.legal_name,
          registrationNumber: row.registration_number,
          country: row.country,
          directorName: row.director_name,
        },
      );
      if (result.status === 'read') {
        await supabaseAdmin
          .from(BUSINESS_TABLE)
          .update({ document_check: result })
          .eq('id', row.id);
      }
      return result;
    } catch {
      return null;
    }
  };

  const applications = await Promise.all(
    rows.map(async (row) => {
      const { data: signed } = await supabaseAdmin.storage
        .from(KYC_BUCKET)
        .createSignedUrl(row.document_path, SIGNED_URL_EXPIRY_SEC);
      return {
        id: row.id,
        walletAddress: row.wallet_address,
        legalName: row.legal_name,
        registrationNumber: row.registration_number,
        country: row.country,
        directorName: row.director_name,
        accountHolder: {
          verifiedName: holders.get(row.wallet_address)?.full_name ?? null,
          idType: holders.get(row.wallet_address)?.id_type ?? null,
          idCountry: holders.get(row.wallet_address)?.id_country ?? null,
          tier: holders.get(row.wallet_address)?.tier ?? null,
          directorIsAccountHolder: sameName(
            holders.get(row.wallet_address)?.full_name,
            row.director_name,
          ),
        },
        status: row.status,
        submittedAt: row.submitted_at,
        reviewedAt: row.reviewed_at,
        reviewedBy: row.reviewed_by,
        reviewNote: row.review_note,
        documentUrl: signed?.signedUrl ?? null,
        documentCheck: await readCertificate(row),
        // Pending applications are screened by company name when staff list them.
        screening: row.status === 'pending' ? await screenCompany(row) : null,
      };
    }),
  );
  return NextResponse.json({ success: true, data: applications });
}

export async function POST(request: NextRequest) {
  if (!isStaff(request)) return fail(401, 'Unauthorized');

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail(400, 'The request is not valid JSON.');
  }

  const id = typeof body.id === 'string' ? body.id.trim() : '';
  const decision = body.decision;
  const reviewer = cleanText(body.reviewer, 2, 120);
  const reviewNote = cleanText(body.note, 0, 500) ?? '';

  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail(400, "id must be the application's id.");
  if (decision !== 'approve' && decision !== 'reject') {
    return fail(400, 'decision must be "approve" or "reject".');
  }
  if (!reviewer) return fail(400, 'reviewer (your name) is required.');
  if (decision === 'reject' && !reviewNote) {
    return fail(400, 'A refusal needs a note; the applicant is shown it.');
  }

  const newStatus = decision === 'approve' ? 'approved' : 'rejected';

  // A company whose name matches a sanctions list is not approved until staff
  // have decided that screening; nor is one that could not be screened.
  if (decision === 'approve') {
    const { data: application } = await supabaseAdmin
      .from(BUSINESS_TABLE)
      .select('id, wallet_address, legal_name, country, status')
      .eq('id', id)
      .maybeSingle();
    if (application?.status === 'pending') {
      const screening = await screenCompany(application);
      if (screening.blocksApproval)
        return fail(409, screening.reason ?? 'Screening is not complete.');
    }
  }

  // Claim the application first: only a pending one can be decided, and only
  // once, whoever else is reviewing at the same moment.
  const { data: claimed, error: claimError } = await supabaseAdmin
    .from(BUSINESS_TABLE)
    .update({
      status: newStatus,
      reviewed_at: new Date().toISOString(),
      reviewed_by: reviewer,
      review_note: reviewNote || null,
    })
    .eq('id', id)
    .eq('status', 'pending')
    .select('id, wallet_address');
  if (claimError)
    return fail(500, `Could not record the decision (${claimError.code ?? 'unknown'}).`);
  const application = claimed?.[0];
  if (!application) return fail(409, 'No pending application has that id.');

  if (decision === 'reject') {
    note('rejected', { id, reviewer });
    return NextResponse.json({ success: true, data: { id, status: newStatus } });
  }

  const { data: promoted, error: tierError } = await supabaseAdmin
    .from('user_kyc_profiles')
    .update({ tier: BUSINESS_TIER })
    .eq('wallet_address', application.wallet_address)
    .eq('tier', BUSINESS_PREREQUISITE_TIER)
    .select('wallet_address');

  if (tierError || !promoted?.length) {
    // The account could not be raised: put the application back so that it is
    // not recorded as approved while the account is still on its old tier.
    await supabaseAdmin
      .from(BUSINESS_TABLE)
      .update({ status: 'pending', reviewed_at: null, reviewed_by: null, review_note: null })
      .eq('id', id);
    note('error', { id, stage: 'tier_update', code: tierError?.code });
    return fail(
      409,
      tierError
        ? `Could not raise the account's tier (${tierError.code ?? 'unknown'}). The application is still pending.`
        : 'The account is not on tier 3, so it was not raised. The application is still pending.',
    );
  }

  note('approved', { id, reviewer, tier_to: BUSINESS_TIER });
  return NextResponse.json({ success: true, data: { id, status: newStatus, tier: BUSINESS_TIER } });
}
