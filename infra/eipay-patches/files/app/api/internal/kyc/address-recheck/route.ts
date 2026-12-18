/**
 * Staff's side of flagged utility bills.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 *
 * Every call needs the server's INTERNAL_API_KEY in x-internal-auth; it is
 * used from the server itself by infra/scripts/eipay-address.sh.
 *
 * GET  ?status=open|cleared → flags, each with a one-hour link to the bill.
 * POST { id, decision: "clear" | "block", reviewer, note } → the decision,
 *      recorded with who made it and when. Neither changes the tier.
 */
import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase';
import { cleanText } from '@/app/lib/business-verification';
import {
  KYC_BUCKET,
  OPEN_STATUSES,
  RECHECK_TABLE,
  recheckState,
  type RecheckRow,
} from '@/app/lib/address-recheck';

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
  if (wanted !== 'open' && wanted !== 'cleared') return fail(400, 'status must be open or cleared');

  const { data, error } = await supabaseAdmin
    .from(RECHECK_TABLE)
    .select('*')
    .in('status', wanted === 'open' ? OPEN_STATUSES : ['cleared'])
    .order('created_at', { ascending: true })
    .limit(100);
  if (error) return fail(500, `Could not read the flags (${error.code ?? 'unknown'}).`);

  const rows = (data ?? []) as RecheckRow[];
  const flags = await Promise.all(
    rows.map(async (row) => {
      const { data: signed } = row.document_path
        ? await supabaseAdmin.storage.from(KYC_BUCKET).createSignedUrl(row.document_path, 3600)
        : { data: null };
      const { data: profile } = await supabaseAdmin
        .from('user_kyc_profiles')
        .select('full_name, tier, address_street, address_country')
        .ilike('wallet_address', row.wallet_address)
        .maybeSingle();
      return {
        id: row.id,
        walletAddress: row.wallet_address,
        state: recheckState(row),
        flags: row.flags ?? [],
        matches: row.document_check?.matches ?? [],
        deadline: row.deadline,
        uploads: row.uploads,
        createdAt: row.created_at,
        resolvedAt: row.resolved_at,
        resolvedBy: row.resolved_by,
        note: row.note,
        documentUrl: signed?.signedUrl ?? null,
        accountHolder: profile
          ? {
              verifiedName: profile.full_name ?? null,
              tier: Number(profile.tier ?? 0),
              addressEntered: [profile.address_street, profile.address_country]
                .filter(Boolean)
                .join(', '),
            }
          : null,
      };
    }),
  );
  return NextResponse.json({ success: true, data: flags });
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
  const reason = cleanText(body.note, 0, 500);
  const decision = body.decision;
  if (!id) return fail(400, 'id is required.');
  if (decision !== 'clear' && decision !== 'block')
    return fail(400, 'decision must be clear or block.');
  if (!reviewer) return fail(400, 'Give the name of the person deciding.');
  if (decision === 'block' && !reason) return fail(400, 'A hold needs a reason.');

  const { data, error } = await supabaseAdmin
    .from(RECHECK_TABLE)
    .update({
      status: decision === 'clear' ? 'cleared' : 'blocked',
      resolved_at: new Date().toISOString(),
      resolved_by: reviewer,
      note: reason,
    })
    .eq('id', id)
    .in('status', OPEN_STATUSES)
    .select('id, status');
  if (error) return fail(500, `Could not record the decision (${error.code ?? 'unknown'}).`);
  if (!data || data.length === 0) return fail(404, 'No open flag has that id.');

  console.log(
    JSON.stringify({ feature: 'kyc', step: 'address_recheck', outcome: `staff_${decision}`, id }),
  );
  return NextResponse.json({ success: true, data: data[0] });
}
