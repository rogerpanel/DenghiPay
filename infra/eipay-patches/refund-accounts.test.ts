/**
 * Tests for several saved bank accounts per user and currency, with the
 * database replaced by an in-memory stub. Run inside a patched eipay checkout
 * by infra/eipay-patches/test.sh.
 */
import { NextRequest } from 'next/server';

const WALLET = '0xabc0000000000000000000000000000000000005';
const OTHER = '0xabc0000000000000000000000000000000000006';

jest.mock('@/app/lib/rate-limit', () => ({
  rateLimit: jest.fn(async () => ({ success: true })),
  withRateLimit: (handler: unknown) => handler,
}));
jest.mock('@/app/lib/server-analytics', () => ({
  trackApiRequest: jest.fn(),
  trackApiResponse: jest.fn(),
  trackApiError: jest.fn(),
}));
jest.mock('@/app/lib/kyc-profile-server', () => ({
  getKycFullName: jest.fn(async () => ({ ok: true, fullName: 'Ada Obi' })),
}));
jest.mock('@/app/lib/refund-account-institutions', () => ({
  resolveInstitutionForCurrency: jest.fn(async (_c: string, code: string) => ({
    ok: true,
    institution: { code, name: `Bank ${code}` },
  })),
}));
jest.mock('@/app/utils', () => ({
  normalizeRefundAccountCurrency: (c: string | null | undefined) =>
    typeof c === 'string' && /^[A-Za-z]{3}$/.test(c.trim()) ? c.trim().toUpperCase() : null,
}));

type Row = Record<string, any>;
let rows: Row[];
let clock: number;

jest.mock('@/app/lib/supabase', () => {
  const query = () => {
    const filters: [string, unknown][] = [];
    let mode: 'select' | 'update' | 'upsert' | 'delete' = 'select';
    let payload: Row = {};
    let conflict: string[] = [];
    const match = (r: Row) => filters.every(([k, v]) => r[k] === v);
    const run = (): Row[] => {
      if (mode === 'upsert') {
        const found = rows.find((r) => conflict.every((k) => r[k] === payload[k]));
        const stamp = new Date(clock++).toISOString();
        if (found) return [Object.assign(found, payload, { updated_at: stamp })];
        // The partial unique index: one default per wallet and currency.
        if (
          payload.is_default &&
          rows.some(
            (r) =>
              r.is_default &&
              r.normalized_wallet_address === payload.normalized_wallet_address &&
              r.currency === payload.currency,
          )
        ) {
          throw new Error('two defaults');
        }
        const row = {
          id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, '0')}`,
          updated_at: stamp,
          ...payload,
        };
        rows.push(row);
        return [row];
      }
      const hit = rows.filter(match);
      if (mode === 'update') hit.forEach((r) => Object.assign(r, payload));
      if (mode === 'delete') rows = rows.filter((r) => !match(r));
      return hit;
    };
    const b: any = {
      select: () => b,
      eq: (k: string, v: unknown) => (filters.push([k, v]), b),
      update: (p: Row) => ((mode = 'update'), (payload = p), b),
      delete: () => ((mode = 'delete'), b),
      upsert: (p: Row, o: { onConflict: string }) => (
        (mode = 'upsert'),
        (payload = p),
        (conflict = o.onConflict.split(',')),
        b
      ),
      single: async () => ({ data: run()[0] ?? null, error: null }),
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => unknown) => resolve({ data: run(), error: null }),
    };
    return b;
  };
  return { supabaseAdmin: { from: () => query() } };
});

import { handleGetRefundAccount, handlePutRefundAccount } from '@/app/lib/refund-account-api';
import { POST as select, DELETE as remove } from '@/app/api/v1/refund-account/select/route';

const save = (code: string, number: string, wallet = WALLET, accountName = 'OBI ADA') =>
  handlePutRefundAccount({
    headers: { get: (n) => (n === 'x-wallet-address' ? wallet : null) },
    json: async () => ({
      currency: 'NGN',
      institution: `Bank ${code}`,
      institutionCode: code,
      accountIdentifier: number,
      accountName,
    }),
  });

const read = async (wallet = WALLET) =>
  (
    await handleGetRefundAccount({
      headers: { get: (n) => (n === 'x-wallet-address' ? wallet : null) },
      nextUrl: { searchParams: { get: (n) => (n === 'currency' ? 'NGN' : null) } },
    })
  ).body as { data: Row | null; accounts?: Row[] };

const defaults = () => rows.filter((r) => r.is_default && r.normalized_wallet_address === WALLET);

beforeEach(() => {
  rows = [];
  clock = Date.parse('2026-12-15T00:00:00Z');
});

describe('several bank accounts', () => {
  it('a second account is added beside the first and becomes the default', async () => {
    expect((await save('GTB', '0237560451')).status).toBe(200);
    expect((await save('UBA', '1000000001')).status).toBe(200);
    const body = await read();
    expect(body.accounts).toHaveLength(2);
    expect(body.data).toMatchObject({ institutionCode: 'UBA', accountNumber: '1000000001' });
    expect(defaults()).toHaveLength(1);
  });

  it('saving the same account again does not duplicate it', async () => {
    await save('GTB', '0237560451');
    await save('GTB', '0237560451');
    expect((await read()).accounts).toHaveLength(1);
  });

  it('switching makes another saved account the one an order uses', async () => {
    await save('GTB', '0237560451');
    await save('UBA', '1000000001');
    const gtb = rows.find((r) => r.institution_code === 'GTB')!;
    const res = await select(
      new NextRequest('https://eipay.test/api/v1/refund-account/select', {
        method: 'POST',
        headers: { 'x-wallet-address': WALLET, 'content-type': 'application/json' },
        body: JSON.stringify({ currency: 'NGN', id: gtb.id }),
      }),
    );
    expect(res.status).toBe(200);
    expect((await read()).data).toMatchObject({ institutionCode: 'GTB' });
    expect(defaults()).toHaveLength(1);
  });

  it('removing the default promotes the remaining account', async () => {
    await save('GTB', '0237560451');
    await save('UBA', '1000000001');
    const uba = rows.find((r) => r.institution_code === 'UBA')!;
    const res = await remove(
      new NextRequest(`https://eipay.test/api/v1/refund-account/select?currency=NGN&id=${uba.id}`, {
        method: 'DELETE',
        headers: { 'x-wallet-address': WALLET },
      }),
    );
    expect(res.status).toBe(200);
    const body = await read();
    expect(body.accounts).toHaveLength(1);
    expect(body.data).toMatchObject({ institutionCode: 'GTB' });
    expect(defaults()).toHaveLength(1);
  });

  it('nobody can switch to or remove another user’s account', async () => {
    await save('GTB', '0237560451');
    await save('UBA', '2000000002', OTHER);
    const theirs = rows.find((r) => r.normalized_wallet_address === OTHER)!;
    const sel = await select(
      new NextRequest('https://eipay.test/api/v1/refund-account/select', {
        method: 'POST',
        headers: { 'x-wallet-address': WALLET, 'content-type': 'application/json' },
        body: JSON.stringify({ currency: 'NGN', id: theirs.id }),
      }),
    );
    const del = await remove(
      new NextRequest(
        `https://eipay.test/api/v1/refund-account/select?currency=NGN&id=${theirs.id}`,
        {
          method: 'DELETE',
          headers: { 'x-wallet-address': WALLET },
        },
      ),
    );
    expect(sel.status).toBe(404);
    expect(del.status).toBe(404);
    expect((await read(OTHER)).accounts).toHaveLength(1);
    expect((await read()).data).toMatchObject({ institutionCode: 'GTB' });
  });

  it('a sixth account is refused; the name rule still applies to every account', async () => {
    for (let i = 1; i <= 5; i++) expect((await save('GTB', `000000000${i}`)).status).toBe(200);
    const sixth = await save('GTB', '0000000006');
    expect(sixth.status).toBe(409);
    expect((await read()).accounts).toHaveLength(5);
    rows = [];
    expect((await save('GTB', '0237560451', WALLET, 'Somebody Else')).status).toBe(422);
    expect(rows).toHaveLength(0);
  });

  it('refuses without sign-in', async () => {
    const res = await select(
      new NextRequest('https://eipay.test/api/v1/refund-account/select', {
        method: 'POST',
        body: JSON.stringify({ currency: 'NGN', id: 'x' }),
      }),
    );
    expect(res.status).toBe(401);
  });
});
