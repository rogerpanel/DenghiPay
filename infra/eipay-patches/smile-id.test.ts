/**
 * Tests for the Smile ID changes in apply.mjs. They run inside a patched eipay
 * checkout, with Smile ID and the database replaced by stubs:
 *
 *   infra/eipay-patches/test.sh /path/to/eipay
 *
 * The stubbed replies have the shape smile-identity-core 3.1.0 returns for a
 * job status. That shape still has to be confirmed against Smile ID's sandbox
 * (docs/EIPAY_INTEGRATION.md §1.4).
 */
import { createHmac } from 'crypto';
import { NextRequest } from 'next/server';

const WALLET = '0xabc0000000000000000000000000000000000001';

const submitJob = jest.fn();
const getJobStatus = jest.fn();
jest.mock('smile-identity-core', () => ({
  __esModule: true,
  default: {
    WebApi: function WebApi() {
      return { submit_job: submitJob };
    },
    Utilities: function Utilities() {
      return { get_job_status: getJobStatus };
    },
  },
}));

jest.mock('@/app/lib/rate-limit', () => ({
  rateLimit: jest.fn(async () => ({ success: true })),
}));

/** The profile row the routes read, and every update they write. */
let profile: Record<string, unknown> | null;
let updates: Record<string, unknown>[];

jest.mock('@/app/lib/supabase', () => {
  const builder = () => {
    let update: Record<string, unknown> | null = null;
    let otherWallet = false;
    const b: any = {
      select: () => b,
      eq: () => b,
      gte: () => b,
      limit: () => b,
      neq: () => {
        otherWallet = true;
        return b;
      },
      update: (payload: Record<string, unknown>) => {
        update = payload;
        updates.push(payload);
        return b;
      },
      // No other account holds the document; the wallet's own row is `profile`.
      maybeSingle: async () => ({
        data: otherWallet ? null : profile,
        error: null,
      }),
      then: (resolve: (v: unknown) => unknown) =>
        resolve({
          data: update ? [{ wallet_address: WALLET }] : null,
          error: null,
        }),
    };
    return b;
  };
  return {
    supabaseAdmin: {
      from: () => builder(),
      rpc: async () => ({ data: 1, error: null }),
    },
  };
});

import { POST as submit } from '@/app/api/kyc/smile-id/route';
import { POST as callback } from '@/app/api/kyc/smile-id/callback/route';

const submitRequest = (id_info: Record<string, string>, partner_params = {}) =>
  new NextRequest('https://eipay.test/api/kyc/smile-id', {
    method: 'POST',
    headers: { 'x-wallet-address': WALLET },
    body: JSON.stringify({
      images: [{ image_type_id: 2, image: 'x' }],
      partner_params,
      id_info,
    }),
  });

const callbackRequest = () => {
  const timestamp = new Date().toISOString();
  const signature = createHmac('sha256', 'test-key')
    .update(timestamp)
    .update('0000')
    .update('sid_request')
    .digest('base64');
  return new NextRequest('https://eipay.test/api/kyc/smile-id/callback', {
    method: 'POST',
    body: JSON.stringify({
      timestamp,
      signature,
      partner_params: { user_id: `user-${WALLET}`, job_id: 'job-1' },
    }),
  });
};

const finished = (result: Record<string, unknown>, success = true) => ({
  job_complete: true,
  job_success: success,
  result,
});

const tierUpdate = () => updates.find((u) => 'tier' in u);

beforeEach(() => {
  process.env.SMILE_IDENTITY_PARTNER_ID = '0000';
  process.env.SMILE_IDENTITY_API_KEY = 'test-key';
  process.env.SMILE_ID_CALLBACK_URL = 'https://eipay.test/callback';
  // Production mode: what Smile ID returns is the person's own details.
  process.env.SMILE_IDENTITY_SERVER = '1';
  delete process.env.SMILE_ID_SANDBOX_RESULT;
  submitJob.mockReset();
  getJobStatus.mockReset();
  updates = [];
  profile = { tier: 1, platform: [], is_injected_wallet: false };
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('submitting an ID', () => {
  it('sends a BVN to Biometric KYC as an entered number and saves what the authority returned', async () => {
    submitJob.mockResolvedValue(
      finished({
        ResultText: 'Enroll User',
        Actions: { Verify_ID_Number: 'Verified' },
        FullName: 'Ada Obi',
        IDNumber: '12345678901',
        DOB: '1990-02-03',
      }),
    );

    const res = await submit(
      submitRequest({ country: 'NG', id_type: 'BVN', id_number: '123 4567 8901' }),
    );

    expect(res.status).toBe(200);
    const [partnerParams, , idInfo] = submitJob.mock.calls[0];
    expect(partnerParams.job_type).toBe(1);
    expect(idInfo).toMatchObject({ entered: 'true', id_number: '12345678901' });
    expect(tierUpdate()).toMatchObject({
      tier: 2,
      full_name: 'Ada Obi',
      id_number: '12345678901',
      date_of_birth: '1990-02-03',
    });
  });

  it('sends a NIN as NIN_V2', async () => {
    submitJob.mockResolvedValue(finished({ Actions: { Verify_ID_Number: 'Verified' } }));

    await submit(submitRequest({ country: 'NG', id_type: 'NIN_SLIP', id_number: '12345678901' }));

    expect(submitJob.mock.calls[0][2].id_type).toBe('NIN_V2');
    expect(tierUpdate()).toMatchObject({ tier: 2, id_type: 'NIN_SLIP' });
  });

  it('refuses a Nigerian document Smile ID does not verify, without using a try', async () => {
    const res = await submit(submitRequest({ country: 'NG', id_type: 'IDENTITY_CARD' }));

    expect(res.status).toBe(400);
    expect(submitJob).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it.each([
    ['0', '1', '1'],
    ['1', '0', undefined],
  ])(
    "in server mode %s with SMILE_ID_SANDBOX_RESULT=%s sends sandbox_result %s, never the browser's",
    async (mode, setting, sent) => {
      process.env.SMILE_IDENTITY_SERVER = mode;
      process.env.SMILE_ID_SANDBOX_RESULT = setting;
      submitJob.mockResolvedValue(finished({}, false));

      await submit(
        submitRequest({ country: 'KE', id_type: 'PASSPORT' }, { sandbox_result: '0', x: 'kept' }),
      );

      const [partnerParams] = submitJob.mock.calls[0];
      expect(partnerParams.sandbox_result).toBe(sent);
      expect(partnerParams.x).toBe('kept');
    },
  );

  it('refuses a BVN the authority did not confirm, even when the job succeeded', async () => {
    submitJob.mockResolvedValue(
      finished({
        ResultText: 'Issuer unavailable',
        Actions: { Verify_ID_Number: 'Issuer Unavailable' },
      }),
    );

    const res = await submit(
      submitRequest({ country: 'NG', id_type: 'BVN', id_number: '12345678901' }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).message).toBe('Issuer unavailable');
    expect(tierUpdate()).toBeUndefined();
  });

  it('sends a passport to Document Verification and keeps only a usable date of birth', async () => {
    submitJob.mockResolvedValue(
      finished({
        ResultText: 'Document Verified',
        Actions: { Verify_Document: 'Passed' },
        FullName: 'Jane Wanjiru',
        IDNumber: 'AK0123456',
        DOB: 'Not Available',
      }),
    );

    const res = await submit(submitRequest({ country: 'KE', id_type: 'PASSPORT' }));

    expect(res.status).toBe(200);
    const [partnerParams, , idInfo] = submitJob.mock.calls[0];
    expect(partnerParams.job_type).toBe(6);
    expect(idInfo.entered).toBeUndefined();
    expect(tierUpdate()).toMatchObject({
      tier: 2,
      full_name: 'Jane Wanjiru',
      id_number: 'AK0123456',
      id_country: 'KE',
      id_type: 'PASSPORT',
      date_of_birth: null,
    });
  });

  it("keeps the user's own name in the sandbox, where Smile ID returns a test persona", async () => {
    process.env.SMILE_IDENTITY_SERVER = '0';
    submitJob.mockResolvedValue(
      finished({
        ResultText: 'Document Verified',
        Actions: { Verify_Document: 'Passed' },
        FullName: 'JOE LEO DOE',
        IDNumber: 'A00000000',
      }),
    );

    const res = await submit(submitRequest({ country: 'NG', id_type: 'PASSPORT' }));

    expect(res.status).toBe(200);
    expect(tierUpdate()).toMatchObject({ tier: 2, id_type: 'PASSPORT' });
    expect(tierUpdate().full_name).toBeUndefined();
  });

  it('refuses a failed job', async () => {
    submitJob.mockResolvedValue(finished({ ResultText: 'Document not verified' }, false));

    const res = await submit(submitRequest({ country: 'UG', id_type: 'PASSPORT' }));

    expect(res.status).toBe(400);
    expect(tierUpdate()).toBeUndefined();
  });

  it.each([
    ['Smile ID has not finished', () => submitJob.mockResolvedValue({ job_complete: false })],
    [
      'waiting for the result timed out',
      () => submitJob.mockRejectedValue(new Error('Timeout waiting for job status response.')),
    ],
  ])(
    "answers pending and notes only the document's country and type when %s",
    async (_n, arrange) => {
      arrange();

      const res = await submit(submitRequest({ country: 'TZ', id_type: 'PASSPORT' }));

      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe('pending');
      expect(updates).toEqual([{ id_type: 'PASSPORT', id_country: 'TZ' }]);
    },
  );
});

describe("Smile ID's callback", () => {
  it('promotes on the signed job status and saves the confirmed ID number', async () => {
    profile = { ...profile, id_country: 'TZ', id_type: 'PASSPORT', id_number: null };
    getJobStatus.mockResolvedValue(
      finished({ FullName: 'Asha Juma', IDNumber: 'TAE123456', DOB: '1988-11-30' }),
    );

    const res = await callback(callbackRequest());

    expect((await res.json()).action).toBe('verified');
    expect(tierUpdate()).toMatchObject({
      tier: 2,
      full_name: 'Asha Juma',
      id_number: 'TAE123456',
      date_of_birth: '1988-11-30',
      attempts: 0,
    });
  });

  it('does not promote a failed job whose ID number was confirmed', async () => {
    profile = { ...profile, id_country: 'NG', id_type: 'BVN', id_number: null };
    getJobStatus.mockResolvedValue(
      finished(
        { ResultText: 'Failed face match', Actions: { Verify_ID_Number: 'Verified' } },
        false,
      ),
    );

    const res = await callback(callbackRequest());

    expect((await res.json()).action).toBe('none');
    expect(updates).toEqual([]);
  });

  it('does not write an ID number when the submission noted no document', async () => {
    getJobStatus.mockResolvedValue(finished({ IDNumber: 'TAE123456' }));

    await callback(callbackRequest());

    expect(tierUpdate()).toMatchObject({ tier: 2 });
    expect(tierUpdate()).not.toHaveProperty('id_number');
  });
});
