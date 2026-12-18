/**
 * Staff's side of sanctions screening.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 *
 * Every call needs the server's INTERNAL_API_KEY in x-internal-auth; it is
 * used from the server itself by infra/scripts/eipay-screening.sh.
 *
 * GET  ?status=open|all → accounts whose newest screening needs a decision
 *      (hold, review) or, with "all", the newest screening of every account.
 * POST { id, decision: "clear" | "block", reviewer, note } → the decision on
 *      that screening, recorded with who made it and when.
 */
import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase';
import { cleanText } from '@/app/lib/business-verification';
import { SCREENING_TABLE, type ScreeningRow } from '@/app/lib/sanctions-screening';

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

export async function GET(request: NextRequest) {
  if (!isStaff(request)) return fail(401, 'Unauthorized');
  const wanted = request.nextUrl.searchParams.get('status') ?? 'open';
  if (wanted !== 'open' && wanted !== 'all') return fail(400, 'status must be open or all');

  const { data, error } = await supabaseAdmin
    .from(SCREENING_TABLE)
    .select('*')
    .order('created_at', { ascending: false })
    .limit(1000);
  if (error) return fail(500, `Could not read the screenings (${error.code ?? 'unknown'}).`);

  // The newest screening of each sender or company is its state.
  const newest = new Map<string, ScreeningRow>();
  for (const row of (data ?? []) as ScreeningRow[]) {
    const key = `${row.subject}:${row.subject_key}`;
    if (!newest.has(key)) newest.set(key, row);
  }
  const rows = [...newest.values()].filter(
    (r) => wanted === 'all' || r.status === 'hold' || r.status === 'review',
  );

  const out = await Promise.all(
    rows.slice(0, 100).map(async (row) => {
      const { data: profile } = await supabaseAdmin
        .from('user_kyc_profiles')
        .select('full_name, date_of_birth, tier, id_country')
        .ilike('wallet_address', row.wallet_address)
        .maybeSingle();
      return {
        id: row.id,
        walletAddress: row.wallet_address,
        subject: row.subject,
        subjectName: row.subject_name,
        subjectDetail: row.subject_detail,
        status: row.status,
        matchStatus: row.match_status,
        riskLevel: row.risk_level,
        sanctionsHits: row.sanctions_hits,
        pepHits: row.pep_hits,
        otherHits: row.other_hits,
        hits: row.summary ?? [],
        sandbox: row.sandbox,
        screenedAt: row.created_at,
        resolvedAt: row.resolved_at,
        resolvedBy: row.resolved_by,
        note: row.note,
        accountHolder: profile
          ? {
              verifiedName: profile.full_name ?? null,
              dateOfBirth: profile.date_of_birth ?? null,
              country: profile.id_country ?? null,
              tier: Number(profile.tier ?? 0),
            }
          : null,
      };
    }),
  );
  return NextResponse.json({ success: true, data: out });
}

export async function POST(request: NextRequest) {
  if (!isStaff(request)) return fail(401, 'Unauthorized');
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail(400, 'The request could not be read.');
  }
  const id = cleanText(body.id, 36, 36);
  const reviewer = cleanText(body.reviewer, 2, 100);
  const reason = cleanText(body.note, 3, 500);
  const decision = body.decision;
  if (!id) return fail(400, 'id is required.');
  if (decision !== 'clear' && decision !== 'block')
    return fail(400, 'decision must be clear or block.');
  if (!reviewer) return fail(400, 'Give the name of the person deciding.');
  // Both ways: an auditor will ask why a match was dismissed as much as why it was upheld.
  if (!reason) return fail(400, 'Give the reason for the decision.');

  const { data, error } = await supabaseAdmin
    .from(SCREENING_TABLE)
    .update({
      status: decision === 'clear' ? 'cleared' : 'blocked',
      resolved_at: new Date().toISOString(),
      resolved_by: reviewer,
      note: reason,
    })
    .eq('id', id)
    .in('status', ['hold', 'review'])
    .select('id, status');
  if (error) return fail(500, `Could not record the decision (${error.code ?? 'unknown'}).`);
  if (!data || data.length === 0) return fail(404, 'No screening awaiting a decision has that id.');

  console.log(
    JSON.stringify({
      feature: 'kyc',
      step: 'sanctions_screening',
      outcome: `staff_${decision}`,
      id,
    }),
  );
  return NextResponse.json({ success: true, data: data[0] });
}
