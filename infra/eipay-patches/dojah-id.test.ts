/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';

jest.mock('@/app/lib/rate-limit', () => ({ rateLimit: async () => ({ success: true }) }));

type Row = Record<string, unknown>;
const db: {
  profile: Row | null;
  owner: Row | null;
  updates: Row[];
  uploads: string[];
  attempts: number;
  updateError: { code: string } | null;
} = { profile: null, owner: null, updates: [], uploads: [], attempts: 0, updateError: null };

jest.mock('@/app/lib/supabase', () => {
  const table = () => {
    let patch: Row | null = null;
    let lookingForOwner = false;
    const q: Record<string, unknown> = {
      select: () => q,
      eq: () => q,
      gte: () => q,
      limit: () => q,
      neq: () => ((lookingForOwner = true), q),
      update: (p: Row) => ((patch = p), q),
      maybeSingle: async () => ({ data: lookingForOwner ? db.owner : db.profile, error: null }),
      then: (ok: (v: unknown) => unknown) => {
        db.updates.push(patch as Row);
        const real = 'tier' in (patch as Row);
        return Promise.resolve(
          real && db.updateError
            ? { data: null, error: db.updateError }
            : { data: [{ wallet_address: 'w' }], error: null },
        ).then(ok);
      },
    };
    return q;
  };
  return {
    supabaseAdmin: {
      from: table,
      rpc: async () => ({ data: db.attempts >= 5 ? -2 : ++db.attempts, error: null }),
      storage: {
        from: () => ({
          upload: async (path: string) => (db.uploads.push(path), { error: null }),
          remove: async () => ({ error: null }),
        }),
      },
    },
  };
});

import { GET, POST } from '@/app/api/kyc/dojah-id/route';
import { parseRegisterDate } from '@/app/lib/dojah-identity';

const WALLET = '0xabc0000000000000000000000000000000000001';
// A real JPEG header, so the picture passes the file-type check.
const SELFIE = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]).toString(
  'base64',
);

const call = (body: Record<string, unknown>, wallet: string | null = WALLET) =>
  POST(
    new NextRequest('http://localhost/api/kyc/dojah-id', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(wallet ? { 'x-wallet-address': wallet } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
const good = {
  idType: 'BVN',
  idNumber: '22222222222',
  selfie: `data:image/jpeg;base64,${SELFIE}`,
  consent: true,
};

// Dojah, answered per path.
let dojah: Record<string, { status: number; body: unknown } | 'down'>;
const sent: { path: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
const live = {
  status: 200,
  body: { entity: { liveness: { liveness_check: true, liveness_probability: 99 } } },
};
const bvnMatch = (
  match = true,
  names: Row = { first_name: 'ADA', middle_name: 'NGOZI', last_name: 'OBI' },
) => ({
  status: 200,
  body: {
    entity: {
      bvn: '2*****22222',
      ...names,
      date_of_birth: '15-Apr-1985',
      selfie_verification: { confidence_value: match ? 99 : 40, match },
    },
  },
});

beforeEach(() => {
  db.profile = {
    tier: 1,
    platform: [{ type: 'phone', verified: true }],
    full_name: null,
    id_type: null,
    is_injected_wallet: false,
  };
  db.owner = null;
  db.updates = [];
  db.uploads = [];
  db.attempts = 0;
  db.updateError = null;
  sent.length = 0;
  dojah = {
    '/api/v1/ml/liveness': live,
    '/api/v1/kyc/bvn/verify': bvnMatch(),
    '/api/v1/kyc/nin/verify': bvnMatch(),
  };
  process.env.DOJAH_APP_ID = 'app';
  process.env.DOJAH_SECRET_KEY = 'secret';
  process.env.DOJAH_BASE_URL = 'https://api.dojah.io';
  delete process.env.DOJAH_LIVENESS_CHECK;
  delete process.env.DOJAH_SELFIE_THRESHOLD;
  jest.spyOn(console, 'log').mockImplementation(() => {});
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    sent.push({
      path,
      body: JSON.parse(init.body as string),
      headers: init.headers as Record<string, string>,
    });
    const answer = dojah[path];
    if (answer === 'down') throw new Error('network');
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }) as unknown as typeof fetch;
});
afterEach(() => jest.restoreAllMocks());

const saved = () => db.updates.find((u) => 'tier' in u);
const logged = () => JSON.stringify((console.log as jest.Mock).mock.calls);

describe('verifying a BVN or NIN with a selfie', () => {
  it('raises a tier 1 account to tier 2 and records the BVN, name and date of birth', async () => {
    const res = await call(good);
    expect(res.status).toBe(200);
    expect(saved()).toMatchObject({
      tier: 2,
      id_type: 'BVN',
      id_number: '22222222222',
      id_country: 'NG',
      full_name: 'ADA NGOZI OBI',
      date_of_birth: '1985-04-15',
      attempts: 0,
    });
    expect(db.uploads[0]).toMatch(/^tier2\/0xabc.*\.jpg$/);
  });

  it('calls Dojah as its documentation says: liveness first, then the match, key sent bare', async () => {
    await call(good);
    expect(sent.map((s) => s.path)).toEqual(['/api/v1/ml/liveness', '/api/v1/kyc/bvn/verify']);
    expect(sent[0].body).toEqual({ image: SELFIE });
    expect(sent[1].body).toEqual({ bvn: '22222222222', selfie_image: SELFIE, threshold: 90 });
    expect(sent[1].headers).toMatchObject({ AppId: 'app', Authorization: 'secret' });
  });

  it('uses the NIN endpoint and field for a NIN, reading its differently spelled names', async () => {
    dojah['/api/v1/kyc/nin/verify'] = {
      status: 200,
      body: {
        entity: {
          firstname: 'ADA',
          surname: 'OBI',
          birthdate: '10-06-1983',
          selfie_verification: { match: true },
        },
      },
    };
    await call({ ...good, idType: 'nin', idNumber: '70123456789' });
    expect(sent[1].path).toBe('/api/v1/kyc/nin/verify');
    expect(sent[1].body.nin).toBe('70123456789');
    expect(saved()).toMatchObject({
      id_type: 'NIN',
      full_name: 'ADA OBI',
      date_of_birth: '1983-06-10',
    });
  });

  it('keeps the tier of a higher account and only replaces its document', async () => {
    db.profile = { ...db.profile, tier: 3, id_type: 'PASSPORT', full_name: 'Obi Ada Ngozi' };
    expect((await call(good)).status).toBe(200);
    expect(saved()).toMatchObject({ tier: 3, id_type: 'BVN' });
  });

  it('refuses a BVN whose name is not the person already verified', async () => {
    db.profile = { ...db.profile, tier: 2, id_type: 'PASSPORT', full_name: 'John Smith' };
    const res = await call(good);
    expect(res.status).toBe(409);
    expect(saved()).toBeUndefined();
  });

  it('in the sandbox stores no invented name and skips the name comparison', async () => {
    process.env.DOJAH_BASE_URL = 'https://sandbox.dojah.io';
    db.profile = { ...db.profile, tier: 2, id_type: 'PASSPORT', full_name: 'John Smith' };
    expect((await call(good)).status).toBe(200);
    expect(saved()).not.toHaveProperty('full_name');
    expect(saved()).not.toHaveProperty('date_of_birth');
  });

  it('refuses when the selfie does not match, and when the face is not live', async () => {
    dojah['/api/v1/kyc/bvn/verify'] = bvnMatch(false);
    expect((await call(good)).status).toBe(400);
    dojah['/api/v1/ml/liveness'] = {
      status: 200,
      body: { entity: { liveness: { liveness_check: false } } },
    };
    const res = await call(good);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/live face/);
    expect(saved()).toBeUndefined();
    expect(db.attempts).toBe(2);
  });

  it('can run without the liveness check when the server says so', async () => {
    process.env.DOJAH_LIVENESS_CHECK = '0';
    await call(good);
    expect(sent.map((s) => s.path)).toEqual(['/api/v1/kyc/bvn/verify']);
  });

  it('refuses a BVN already verified on another account', async () => {
    db.owner = { wallet_address: '0xother' };
    expect((await call(good)).status).toBe(409);
    db.owner = null;
    db.updateError = { code: '23505' };
    expect((await call(good)).status).toBe(409);
  });

  it('gives the try back when Dojah is down, out of funds or refuses our key', async () => {
    for (const answer of [
      'down',
      { status: 402, body: {} },
      { status: 401, body: {} },
      { status: 500, body: {} },
    ] as const) {
      db.updates = [];
      dojah['/api/v1/kyc/bvn/verify'] = answer;
      const res = await call(good);
      expect(res.status).toBe(503);
      expect(db.updates).toContainEqual({ attempts: db.attempts - 1 });
    }
  });

  it('says the number was not found when Dojah rejects the request, and keeps the try spent', async () => {
    dojah['/api/v1/kyc/bvn/verify'] = { status: 400, body: { error: 'BVN not found' } };
    const res = await call(good);
    expect(res.status).toBe(400);
    expect(db.updates).toHaveLength(0);
  });

  it('stops after five tries', async () => {
    db.attempts = 5;
    expect((await call(good)).status).toBe(429);
    expect(sent).toHaveLength(0);
  });

  it('refuses bad input before spending a try or calling Dojah', async () => {
    for (const bad of [
      { ...good, idType: 'PASSPORT' },
      { ...good, idNumber: '1234' },
      { ...good, consent: false },
      { ...good, selfie: '' },
      { ...good, selfie: Buffer.from('%PDF-1.4 not a picture').toString('base64') },
    ]) {
      expect((await call(bad)).status).toBe(400);
    }
    expect((await call(good, null)).status).toBe(401);
    db.profile = { ...db.profile, tier: 0 };
    expect((await call(good)).status).toBe(403);
    db.profile = { ...db.profile, tier: 2, id_type: 'NIN' };
    expect((await call(good)).status).toBe(409);
    expect(db.attempts).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("is not offered, and answers 503, when Dojah's keys are missing", async () => {
    delete process.env.DOJAH_SECRET_KEY;
    expect((await call(good)).status).toBe(503);
    const res = await GET(
      new NextRequest('http://localhost/api/kyc/dojah-id', {
        headers: { 'x-wallet-address': WALLET },
      }),
    );
    expect((await res.json()).data.offer).toBe(false);
  });

  it('is offered from tier 1 until a BVN or NIN is held', async () => {
    const get = async () =>
      (
        await (
          await GET(
            new NextRequest('http://localhost/api/kyc/dojah-id', {
              headers: { 'x-wallet-address': WALLET },
            }),
          )
        ).json()
      ).data.offer;
    expect(await get()).toBe(true);
    db.profile = { ...db.profile, tier: 3, id_type: 'PASSPORT' };
    expect(await get()).toBe(true);
    db.profile = { ...db.profile, tier: 2, id_type: 'BVN' };
    expect(await get()).toBe(false);
    db.profile = { ...db.profile, tier: 0, id_type: null };
    expect(await get()).toBe(false);
  });

  it('never writes the number, the name or the picture to the log', async () => {
    await call(good);
    dojah['/api/v1/kyc/bvn/verify'] = bvnMatch(false);
    await call(good);
    expect(logged()).not.toContain('22222222222');
    expect(logged()).not.toContain('ADA');
    expect(logged()).not.toContain(SELFIE.slice(0, 20));
  });
});

describe('parseRegisterDate', () => {
  it('reads the three forms Dojah uses and refuses anything else', () => {
    expect(parseRegisterDate('1997-05-16')).toBe('1997-05-16');
    expect(parseRegisterDate('10-06-1983')).toBe('1983-06-10');
    expect(parseRegisterDate('15-Apr-1985')).toBe('1985-04-15');
    expect(parseRegisterDate('soon')).toBeNull();
    expect(parseRegisterDate(undefined)).toBeNull();
  });
});
