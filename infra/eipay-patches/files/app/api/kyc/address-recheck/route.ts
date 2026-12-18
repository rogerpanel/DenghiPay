/**
 * The account holder's side of a flagged utility bill.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 *
 * GET  → whether the account is flagged or on hold, why, and until when.
 * POST → a replacement bill (multipart field "file").
 */
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/app/lib/supabase';
import { rateLimit } from '@/app/lib/rate-limit';
import { sniffDocumentType } from '@/app/lib/business-verification';
import {
  KYC_BUCKET,
  MAX_REPLACEMENT_UPLOADS,
  judgeReplacement,
  openRecheck,
  recheckState,
} from '@/app/lib/address-recheck';

const MAX_FILE_BYTES = 5 * 1024 * 1024;

const fail = (status: number, error: string) =>
  NextResponse.json({ success: false, error }, { status });

export async function GET(request: NextRequest) {
  const walletAddress = request.headers.get('x-wallet-address');
  if (!walletAddress) return fail(401, 'Unauthorized');
  try {
    const row = await openRecheck(walletAddress);
    const state = recheckState(row);
    return NextResponse.json({
      success: true,
      data:
        row && state !== 'none'
          ? {
              state,
              flags: row.flags ?? [],
              deadline: row.deadline,
              uploadsLeft: Math.max(0, MAX_REPLACEMENT_UPLOADS - row.uploads),
            }
          : null,
    });
  } catch {
    // Nothing to show is the safe answer when the record cannot be read.
    return NextResponse.json({ success: true, data: null });
  }
}

export async function POST(request: NextRequest) {
  const limited = await rateLimit(request);
  if (!limited.success) return fail(429, 'Too many requests. Please try again later.');

  const walletAddress = request.headers.get('x-wallet-address');
  if (!walletAddress) return fail(401, 'Unauthorized');

  try {
    const row = await openRecheck(walletAddress);
    if (!row) return fail(409, 'No proof of address is being asked for on this account.');
    if (row.uploads >= MAX_REPLACEMENT_UPLOADS) {
      return fail(429, 'You have sent the number of bills allowed. Please contact support.');
    }

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return fail(400, 'The file could not be read. Please try again.');
    }
    const file = form.get('file');
    if (!(file instanceof File) || file.size === 0) return fail(400, 'Attach your utility bill.');
    if (file.size > MAX_FILE_BYTES) return fail(400, 'The bill must be 5 MB or smaller.');
    const bytes = Buffer.from(await file.arrayBuffer());
    const kind = sniffDocumentType(bytes);
    if (!kind) return fail(400, 'The bill must be a PDF, JPEG, PNG or WebP file.');

    const path = `tier3/${walletAddress}/recheck-${Date.now()}-${crypto.randomUUID()}.${kind.ext}`;
    const { error: uploadError } = await supabaseAdmin.storage
      .from(KYC_BUCKET)
      .upload(path, bytes, { contentType: kind.contentType, upsert: false });
    if (uploadError) {
      return fail(500, "We couldn't save your bill. Please try again in a few minutes.");
    }

    const result = await judgeReplacement(
      row,
      walletAddress,
      { bytes, contentType: kind.contentType },
      path,
    );
    return NextResponse.json({ success: true, data: result });
  } catch {
    return fail(500, 'Something went wrong on our side. Please try again.');
  }
}
