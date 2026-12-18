/**
 * @jest-environment node
 */
type Row = Record<string, unknown>;
const db: { profile: Row | null; rows: Row[]; insertFails: boolean; readFails: boolean } = {
  profile: null,
  rows: [],
  insertFails: false,
  readFails: false,
};
jest.mock('@/app/lib/supabase', () => ({
  supabaseAdmin: {
    from: (t: string) => {
      const filters: ((r: Row) => boolean)[] = [];
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (k: string, v: unknown) => (filters.push((r) => r[k] === undefined || r[k] === v), q),
        ilike: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: async () => ({ data: db.profile, error: null }),
        insert: async (r: Row) => {
          if (db.insertFails) return { error: { code: '42P01' } };
          db.rows.unshift({ id: `s${db.rows.length}`, created_at: new Date().toISOString(), ...r });
          return { error: null };
        },
        then: (ok: (v: unknown) => unknown) =>
          Promise.resolve(
            db.readFails
              ? { data: null, error: { code: '42P01' } }
              : {
                  data:
                    t === 'sanctions_screenings'
                      ? db.rows.filter((r) => filters.every((f) => f(r)))
                      : [],
                  error: null,
                },
          ).then(ok),
      };
      return q;
    },
  },
}));
jest.mock('@/app/lib/address-recheck', () => ({
  BLOCKED_MESSAGE: 'held for address',
  isAccountOnHold: jest.fn(async () => false),
}));

import {
  screenCompany,
  decideScreening,
  readScreening,
  screeningGate,
  screeningMode,
} from '@/app/lib/sanctions-screening';
import { transferGate } from '@/app/lib/transfer-gate';
import { isAccountOnHold } from '@/app/lib/address-recheck';

const WALLET = '0xabc0000000000000000000000000000000000001';
const hit = (source_type: string, extra: Row = {}) => ({
  name: ['Ada Obi'],
  source_type,
  match: true,
  match_strength: 'confirmed',
  ...extra,
});
let answer: { status: number; entity?: Row } | 'down';
const sent: Row[] = [];

beforeEach(() => {
  db.profile = { tier: 2, full_name: 'Ada Ngozi Obi', date_of_birth: '1985-04-15' };
  db.rows = [];
  db.insertFails = false;
  db.readFails = false;
  sent.length = 0;
  answer = { status: 200, entity: { match_status: 'No Match', risk_level: 'Low', results: [] } };
  process.env.DOJAH_APP_ID = 'app';
  process.env.DOJAH_SECRET_KEY = 'secret';
  process.env.DOJAH_BASE_URL = 'https://api.dojah.io';
  delete process.env.SANCTIONS_SCREENING;
  delete process.env.SANCTIONS_RESCREEN_DAYS;
  (isAccountOnHold as jest.Mock).mockResolvedValue(false);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  global.fetch = jest.fn(async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(init.body as string));
    if (answer === 'down') throw new Error('network');
    return new Response(JSON.stringify({ entity: answer.entity }), { status: answer.status });
  }) as unknown as typeof fetch;
});
afterEach(() => jest.restoreAllMocks());

describe("reading Dojah's answer", () => {
  it('counts list entries by kind and ignores news articles and non-matches', () => {
    const r = readScreening({
      match_status: 'Confirmed Match',
      risk_level: 'High',
      results: [
        hit('PEP'),
        hit('Sanctions'),
        hit('OTHER'),
        hit('ADVERSE_MEDIA'),
        hit('SANCTION', { match: false }),
      ],
    });
    expect([r.sanctions, r.pep, r.other]).toEqual([1, 1, 1]);
    expect(r.hits[0].kind).toBe('sanctions');
  });
  it('holds on a sanctions match, reviews a PEP, clears nothing found', () => {
    const read = (results: Row[]) => readScreening({ results });
    expect(decideScreening(read([hit('Sanctions')]), false)).toBe('hold');
    expect(decideScreening(read([hit('PEP')]), false)).toBe('review');
    expect(decideScreening(read([]), false)).toBe('clear');
  });
  it('sends a repeat of a match staff already dismissed back for review, not a new hold', () => {
    expect(decideScreening(readScreening({ results: [hit('Sanctions')] }), true)).toBe('review');
  });
});

describe('the mode', () => {
  it('enforces against the live service, only monitors the sandbox, and is off without keys', () => {
    expect(screeningMode()).toBe('enforce');
    process.env.DOJAH_BASE_URL = 'https://sandbox.dojah.io';
    expect(screeningMode()).toBe('monitor');
    process.env.SANCTIONS_SCREENING = 'off';
    expect(screeningMode()).toBe('off');
    delete process.env.SANCTIONS_SCREENING;
    delete process.env.DOJAH_SECRET_KEY;
    expect(screeningMode()).toBe('off');
  });
});

describe('before a transfer', () => {
  it('screens an identified account once, by name and day-first date of birth, and lets a clear one send', async () => {
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: true });
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      schema: 'individual',
      properties: { names: 'Ada Ngozi Obi', date_of_birth: '15-04-1985' },
      screening_options: { sanction: true, pep_check: true, adverse_media_check: false },
    });
    expect(db.rows[0]).toMatchObject({ status: 'clear', wallet_address: WALLET });
  });

  it('does not screen guests or accounts below tier 2', async () => {
    db.profile = { tier: 1, full_name: null };
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: true });
    expect(await screeningGate('guest')).toMatchObject({ allowed: true });
    expect(sent).toHaveLength(0);
  });

  it('refuses a sanctions match, now and on every later try, without saying why', async () => {
    answer = {
      status: 200,
      entity: { match_status: 'Confirmed Match', results: [hit('Sanctions')] },
    };
    const first = await screeningGate(WALLET);
    expect(first).toMatchObject({ allowed: false, status: 403 });
    expect(JSON.stringify(first)).not.toMatch(/sanction/i);
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: false, status: 403 });
    expect(sent).toHaveLength(1);
  });

  it('lets a politically exposed person send, with a flag for staff', async () => {
    answer = { status: 200, entity: { results: [hit('PEP')] } };
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: true });
    expect(db.rows[0].status).toBe('review');
  });

  it('lets a staff-cleared account send and keeps a staff-blocked one out', async () => {
    db.rows = [{ status: 'cleared', created_at: new Date().toISOString() }];
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: true });
    db.rows = [{ status: 'blocked', created_at: new Date().toISOString() }];
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: false, status: 403 });
  });

  it('screens again once the last screening is older than the set days', async () => {
    db.rows = [
      { status: 'clear', created_at: new Date(Date.now() - 31 * 86_400_000).toISOString() },
    ];
    await screeningGate(WALLET);
    expect(sent).toHaveLength(1);
    expect(db.rows).toHaveLength(2);
  });

  it('when Dojah is down: an account never screened waits, one screened before carries on', async () => {
    answer = 'down';
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: false, status: 503 });
    answer = { status: 402 };
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: false, status: 503 });
    db.rows = [
      { status: 'clear', created_at: new Date(Date.now() - 40 * 86_400_000).toISOString() },
    ];
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: true });
  });

  it('does not let an identified account with no name on record send', async () => {
    db.profile = { tier: 2, full_name: null };
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: false, status: 403 });
    expect(sent).toHaveLength(0);
  });

  it('fails closed when its own records cannot be read or written', async () => {
    db.readFails = true;
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: false, status: 503 });
    db.readFails = false;
    db.insertFails = true;
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: false, status: 503 });
  });

  it('in monitor mode records everything and stops nobody', async () => {
    process.env.DOJAH_BASE_URL = 'https://sandbox.dojah.io';
    answer = { status: 200, entity: { results: [hit('Sanctions')] } };
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: true });
    expect(db.rows[0]).toMatchObject({ status: 'hold', sandbox: true });
    answer = 'down';
    db.rows = [];
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: true });
  });

  it('never writes the name or date of birth to the log', async () => {
    answer = { status: 200, entity: { results: [hit('Sanctions')] } };
    await screeningGate(WALLET);
    const logged = JSON.stringify((console.log as jest.Mock).mock.calls);
    expect(logged).not.toContain('Ada');
    expect(logged).not.toContain('1985');
  });
});

describe('a company applying for tier 4', () => {
  const application = {
    id: 'app-1',
    wallet_address: WALLET,
    legal_name: 'Northwind Trading Ltd',
    country: 'NG',
  };

  it('is screened once as an organisation, by its registered name, and may be approved when clear', async () => {
    expect(await screenCompany(application)).toMatchObject({
      status: 'clear',
      blocksApproval: false,
    });
    await screenCompany(application);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      schema: 'organization',
      properties: { names: 'Northwind Trading Ltd' },
    });
    expect(db.rows[0]).toMatchObject({
      subject: 'company',
      subject_key: 'app-1',
      subject_name: 'Northwind Trading Ltd',
    });
  });

  it('cannot be approved on a sanctions match until staff clear it', async () => {
    answer = { status: 200, entity: { results: [hit('Sanctions')] } };
    expect(await screenCompany(application)).toMatchObject({
      status: 'hold',
      blocksApproval: true,
    });
    db.rows[0].status = 'cleared';
    expect(await screenCompany(application)).toMatchObject({
      status: 'cleared',
      blocksApproval: false,
    });
  });

  it('cannot be approved while it cannot be screened', async () => {
    answer = 'down';
    expect(await screenCompany(application)).toMatchObject({ status: null, blocksApproval: true });
  });

  it('is reported but does not block approval against the sandbox', async () => {
    process.env.DOJAH_BASE_URL = 'https://sandbox.dojah.io';
    answer = { status: 200, entity: { results: [hit('Sanctions')] } };
    expect(await screenCompany(application)).toMatchObject({
      status: 'hold',
      blocksApproval: false,
    });
  });

  it("does not disturb the sender's own screening", async () => {
    answer = { status: 200, entity: { results: [hit('Sanctions')] } };
    await screenCompany(application);
    answer = { status: 200, entity: { results: [] } };
    expect(await screeningGate(WALLET)).toMatchObject({ allowed: true, status: 'clear' });
  });
});

describe('the transfer gate', () => {
  it('asks screening first, then the address hold', async () => {
    expect(await transferGate(WALLET)).toMatchObject({ allowed: true });
    (isAccountOnHold as jest.Mock).mockResolvedValue(true);
    expect(await transferGate(WALLET)).toEqual({
      allowed: false,
      status: 403,
      message: 'held for address',
    });
    db.rows = [{ status: 'blocked', created_at: new Date().toISOString() }];
    expect(((await transferGate(WALLET)) as { message: string }).message).toMatch(/under review/);
  });
});
