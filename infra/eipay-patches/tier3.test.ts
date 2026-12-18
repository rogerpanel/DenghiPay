/**
 * Tests for the tier 3 (proof of address) changes in apply.mjs, with Dojah and
 * the database replaced by stubs. Run inside a patched eipay checkout by
 * infra/eipay-patches/test.sh.
 */
import { NextRequest } from 'next/server';

const WALLET = '0xabc0000000000000000000000000000000000003';

jest.mock('@/app/lib/rate-limit', () => ({
  rateLimit: jest.fn(async () => ({ success: true })),
}));

const verifyUtilityBill = jest.fn();
jest.mock('@/app/lib/dojah', () => ({
  verifyUtilityBill: (...args: unknown[]) => verifyUtilityBill(...args),
  isDojahVerificationSuccess: (d: any) => d?.entity?.result?.status === 'success',
}));

let updates: Record<string, unknown>[];
let removed: string[][];
let uploadError: { message: string } | null;

jest.mock('@/app/lib/supabase', () => {
  const builder = () => {
    const b: any = {
      select: () => b,
      eq: () => b,
      update: (payload: Record<string, unknown>) => {
        updates.push(payload);
        return b;
      },
      maybeSingle: async () => ({ data: { tier: 2, platform: [] }, error: null }),
      then: (resolve: (v: unknown) => unknown) =>
        resolve({ data: [{ wallet_address: WALLET }], error: null }),
    };
    return b;
  };
  return {
    supabaseAdmin: {
      from: () => builder(),
      // This is the account's second try.
      rpc: async () => ({ data: 2, error: null }),
      storage: {
        from: () => ({
          upload: async () => ({ error: uploadError }),
          createSignedUrl: async () => ({
            data: { signedUrl: 'https://storage.test/signed' },
            error: null,
          }),
          remove: async (paths: string[]) => {
            removed.push(paths);
            return { error: null };
          },
        }),
      },
    },
  };
});

import { POST } from '@/app/api/kyc/tier3-verify/route';

const request = () => {
  const form = new FormData();
  form.append('file', new File([new Uint8Array([1, 2, 3])], 'bill.jpg', { type: 'image/jpeg' }));
  form.append('countryCode', 'NG');
  form.append('documentType', 'utility_bill');
  form.append('streetAddress', '1 Test Street');
  return new NextRequest('https://eipay.test/api/kyc/tier3-verify', {
    method: 'POST',
    headers: { 'x-wallet-address': WALLET },
    body: form,
  });
};

beforeEach(() => {
  updates = [];
  removed = [];
  uploadError = null;
  verifyUtilityBill.mockReset();
});

describe('tier 3 when the fault is not the user’s', () => {
  it('Dojah unreachable: plain message, upload removed, the try given back, no promotion', async () => {
    verifyUtilityBill.mockRejectedValue(
      new Error('Dojah is not configured: DOJAH_APP_ID and DOJAH_SECRET_KEY are required'),
    );
    const res = await POST(request());
    const body = await res.json();
    expect(res.status).toBe(502);
    expect(body.success).toBe(false);
    expect(body.error).not.toMatch(/dojah|DOJAH|configured/i);
    expect(body.error).toMatch(/not counted/);
    expect(removed).toHaveLength(1);
    expect(updates).toEqual([{ attempts: 1 }]);
  });

  it('storage fault: plain message, the try given back', async () => {
    uploadError = { message: 'Bucket not found' };
    const res = await POST(request());
    const body = await res.json();
    expect(res.status).toBe(500);
    expect(body.error).not.toMatch(/bucket|supabase/i);
    expect(updates).toEqual([{ attempts: 1 }]);
    expect(verifyUtilityBill).not.toHaveBeenCalled();
  });
});

describe('tier 3 verdicts are unchanged', () => {
  it('a bill Dojah rejects costs the try and shows Dojah’s reason', async () => {
    verifyUtilityBill.mockResolvedValue({
      entity: { result: { status: 'failed', message: 'Not a utility bill' } },
    });
    const res = await POST(request());
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error).toBe('Not a utility bill');
    expect(updates).toEqual([]);
  });

  it('a bill Dojah accepts promotes the account to tier 3', async () => {
    verifyUtilityBill.mockResolvedValue({ entity: { result: { status: 'success' } } });
    const res = await POST(request());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ tier: 3, attempts: 0, address_country: 'NG' });
  });
});
