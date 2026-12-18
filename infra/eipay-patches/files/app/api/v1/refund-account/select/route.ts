/**
 * Choosing among, and removing, a user's saved bank accounts.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 *
 * POST   { currency, id } → that account becomes the default
 * DELETE ?currency=&id=   → that account is removed
 * Both answer with the accounts that remain, the default first.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withRateLimit } from '@/app/lib/rate-limit';
import { normalizeRefundAccountCurrency } from '@/app/utils';
import {
  deleteRefundAccount,
  listRefundAccounts,
  mapRefundAccount,
  selectRefundAccount,
} from '@/app/lib/refund-accounts';

const fail = (status: number, error: string) =>
  NextResponse.json({ success: false, error }, { status });
const isId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

async function remaining(walletAddress: string, currency: string) {
  const accounts = (await listRefundAccounts(walletAddress, currency)).map(mapRefundAccount);
  return NextResponse.json({ success: true, data: accounts[0] ?? null, accounts });
}

export const POST = withRateLimit(async (request: NextRequest) => {
  const walletAddress = request.headers.get('x-wallet-address')?.toLowerCase();
  if (!walletAddress) return fail(401, 'Unauthorized');
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const currency = normalizeRefundAccountCurrency(
      typeof body.currency === 'string' ? body.currency : null,
    );
    if (!currency || !isId(body.id)) return fail(400, 'currency and id are required.');
    const chosen = await selectRefundAccount(walletAddress, currency, body.id);
    if (!chosen) return fail(404, 'That account is not saved on your profile.');
    return remaining(walletAddress, currency);
  } catch {
    return fail(500, "We couldn't switch accounts just now. Please try again.");
  }
});

export const DELETE = withRateLimit(async (request: NextRequest) => {
  const walletAddress = request.headers.get('x-wallet-address')?.toLowerCase();
  if (!walletAddress) return fail(401, 'Unauthorized');
  try {
    const currency = normalizeRefundAccountCurrency(request.nextUrl.searchParams.get('currency'));
    const id = request.nextUrl.searchParams.get('id');
    if (!currency || !isId(id)) return fail(400, 'currency and id are required.');
    const removed = await deleteRefundAccount(walletAddress, currency, id);
    if (!removed) return fail(404, 'That account is not saved on your profile.');
    return remaining(walletAddress, currency);
  } catch {
    return fail(500, "We couldn't remove that account just now. Please try again.");
  }
});
