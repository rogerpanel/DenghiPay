/**
 * Tests for the tier 4 (business) application and review routes, with the
 * database and storage replaced by an in-memory stub. Run inside a patched
 * eipay checkout by infra/eipay-patches/test.sh.
 */
import { NextRequest } from 'next/server';

const WALLET = '0xabc0000000000000000000000000000000000004';
const KEY = 'internal-key-for-tests';
const APP_ID = '11111111-2222-3333-4444-555555555555';

jest.mock('@/app/lib/rate-limit', () => ({
  rateLimit: jest.fn(async () => ({ success: true })),
}));

type Row = Record<string, any>;
let tables: Record<string, Row[]>;
let uploaded: string[];
let removed: string[];

jest.mock('@/app/lib/supabase', () => {
  const query = (table: string) => {
    const filters: [string, unknown][] = [];
    let mode: 'select' | 'update' | 'insert' = 'select';
    let payload: Row = {};
    const run = () => {
      const rows = tables[table] ?? (tables[table] = []);
      if (mode === 'insert') {
        const row = {
          id: APP_ID,
          status: 'pending',
          submitted_at: '2026-12-15T00:00:00Z',
          ...payload,
        };
        rows.push(row);
        return [row];
      }
      const hit = rows.filter((r) => filters.every(([k, v]) => r[k] === v));
      if (mode === 'update') hit.forEach((r) => Object.assign(r, payload));
      return hit;
    };
    const b: any = {
      select: () => b,
      order: () => b,
      limit: () => b,
      eq: (k: string, v: unknown) => (filters.push([k, v]), b),
      in: () => b,
      update: (p: Row) => ((mode = 'update'), (payload = p), b),
      insert: (p: Row) => ((mode = 'insert'), (payload = p), b),
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      single: async () => ({ data: run()[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => unknown) => resolve({ data: run(), error: null }),
    };
    return b;
  };
  return {
    supabaseAdmin: {
      from: (table: string) => query(table),
      storage: {
        from: () => ({
          upload: async (path: string) => (uploaded.push(path), { error: null }),
          remove: async (paths: string[]) => (removed.push(...paths), { error: null }),
          createSignedUrl: async () => ({
            data: { signedUrl: 'https://storage.test/signed' },
            error: null,
          }),
        }),
      },
    },
  };
});

import { GET as status, POST as apply } from '@/app/api/kyc/business/route';
import { GET as list, POST as decide } from '@/app/api/internal/kyc/business/route';

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

const application = (
  over: Record<string, string | File | null> = {},
  wallet: string | null = WALLET,
) => {
  const fields: Record<string, string | File | null> = {
    legalName: 'Acme Trading Ltd',
    registrationNumber: 'RC123456',
    country: 'ng',
    directorName: 'Ada Obi',
    file: new File([PDF], 'certificate.pdf', { type: 'application/pdf' }),
    ...over,
  };
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== null) form.append(k, v);
  return new NextRequest('https://eipay.test/api/kyc/business', {
    method: 'POST',
    headers: wallet ? { 'x-wallet-address': wallet } : {},
    body: form,
  });
};

const review = (body: unknown, key: string | null = KEY) =>
  new NextRequest('https://eipay.test/api/internal/kyc/business', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'x-internal-auth': key } : {}) },
    body: JSON.stringify(body),
  });

const tierOf = () => tables.user_kyc_profiles[0].tier;

beforeEach(() => {
  process.env.INTERNAL_API_KEY = KEY;
  tables = {
    user_kyc_profiles: [
      {
        wallet_address: WALLET,
        tier: 3,
        full_name: 'OBI Ada',
        id_type: 'PASSPORT',
        id_country: 'NG',
      },
    ],
    business_verifications: [],
  };
  uploaded = [];
  removed = [];
});

describe('applying', () => {
  it('saves a tier 3 account’s application as pending and does not raise the tier', async () => {
    const res = await apply(application());
    expect(res.status).toBe(201);
    const row = tables.business_verifications[0];
    expect(row).toMatchObject({
      wallet_address: WALLET,
      legal_name: 'Acme Trading Ltd',
      country: 'NG',
      status: 'pending',
    });
    expect(uploaded[0]).toMatch(new RegExp(`^business/${WALLET}/.+\\.pdf$`));
    expect(tierOf()).toBe(3);
  });

  it('refuses without sign-in', async () => {
    expect((await apply(application({}, null))).status).toBe(401);
  });

  it('refuses an account below tier 3', async () => {
    tables.user_kyc_profiles[0].tier = 2;
    const res = await apply(application());
    expect(res.status).toBe(403);
    expect(uploaded).toHaveLength(0);
  });

  it('refuses a second application while one is under review', async () => {
    await apply(application());
    const res = await apply(application());
    expect(res.status).toBe(409);
    expect(tables.business_verifications).toHaveLength(1);
  });

  it('judges the file by its contents, not its name', async () => {
    const fake = new File([new Uint8Array([0x4d, 0x5a, 0x90, 0x00])], 'certificate.pdf', {
      type: 'application/pdf',
    });
    const res = await apply(application({ file: fake }));
    expect(res.status).toBe(400);
    expect(uploaded).toHaveLength(0);
  });

  it('refuses a missing company name or certificate', async () => {
    expect((await apply(application({ legalName: ' ' }))).status).toBe(400);
    expect((await apply(application({ file: null }))).status).toBe(400);
  });

  it('shows the applicant their latest application', async () => {
    await apply(application());
    const res = await status(
      new NextRequest('https://eipay.test/api/kyc/business', {
        headers: { 'x-wallet-address': WALLET },
      }),
    );
    expect((await res.json()).data).toMatchObject({
      status: 'pending',
      legalName: 'Acme Trading Ltd',
    });
  });
});

describe('staff review', () => {
  beforeEach(async () => {
    await apply(application());
  });

  it('refuses a call without the internal key, or with a wrong one', async () => {
    const body = { id: APP_ID, decision: 'approve', reviewer: 'Staff One' };
    expect((await decide(review(body, null))).status).toBe(401);
    expect((await decide(review(body, 'wrong'))).status).toBe(401);
    expect(
      (await list(new NextRequest('https://eipay.test/api/internal/kyc/business'))).status,
    ).toBe(401);
    expect(tierOf()).toBe(3);
  });

  it('lists pending applications with a link to the certificate', async () => {
    const res = await list(
      new NextRequest('https://eipay.test/api/internal/kyc/business?status=pending', {
        headers: { 'x-internal-auth': KEY },
      }),
    );
    const { data } = await res.json();
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ id: APP_ID, registrationNumber: 'RC123456' });
    expect(data[0].documentUrl).toBe('https://storage.test/signed');
    expect(data[0].accountHolder).toMatchObject({
      verifiedName: 'OBI Ada',
      idType: 'PASSPORT',
      directorIsAccountHolder: true,
    });
  });

  it('approval raises tier 3 to tier 4 and records who approved', async () => {
    const res = await decide(review({ id: APP_ID, decision: 'approve', reviewer: 'Staff One' }));
    expect(res.status).toBe(200);
    expect(tierOf()).toBe(4);
    expect(tables.business_verifications[0]).toMatchObject({
      status: 'approved',
      reviewed_by: 'Staff One',
    });
    expect(tables.business_verifications[0].reviewed_at).toBeTruthy();
  });

  it('an application cannot be decided twice', async () => {
    await decide(review({ id: APP_ID, decision: 'approve', reviewer: 'Staff One' }));
    const res = await decide(
      review({ id: APP_ID, decision: 'reject', reviewer: 'Staff Two', note: 'x' }),
    );
    expect(res.status).toBe(409);
    expect(tables.business_verifications[0].status).toBe('approved');
  });

  it('refusal needs a reason, keeps the tier, and shows the reason to the applicant', async () => {
    expect(
      (await decide(review({ id: APP_ID, decision: 'reject', reviewer: 'Staff One' }))).status,
    ).toBe(400);
    const res = await decide(
      review({
        id: APP_ID,
        decision: 'reject',
        reviewer: 'Staff One',
        note: 'Certificate unreadable',
      }),
    );
    expect(res.status).toBe(200);
    expect(tierOf()).toBe(3);
    const mine = await status(
      new NextRequest('https://eipay.test/api/kyc/business', {
        headers: { 'x-wallet-address': WALLET },
      }),
    );
    expect((await mine.json()).data).toMatchObject({
      status: 'rejected',
      reviewNote: 'Certificate unreadable',
    });
  });

  it('approval of an account no longer on tier 3 changes nothing and stays pending', async () => {
    tables.user_kyc_profiles[0].tier = 2;
    const res = await decide(review({ id: APP_ID, decision: 'approve', reviewer: 'Staff One' }));
    expect(res.status).toBe(409);
    expect(tierOf()).toBe(2);
    expect(tables.business_verifications[0]).toMatchObject({
      status: 'pending',
      reviewed_by: null,
    });
  });
});
