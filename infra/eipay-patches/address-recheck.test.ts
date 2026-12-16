/**
 * @jest-environment node
 */
const checkUtilityBill = jest.fn();
jest.mock('@/app/lib/document-check', () => ({
  ...jest.requireActual('@/app/lib/document-check'),
  checkUtilityBill: (...a: unknown[]) => checkUtilityBill(...a),
}));
jest.mock('@anthropic-ai/sdk', () => ({ __esModule: true, default: class {} }));
jest.mock('@anthropic-ai/sdk/helpers/beta/zod', () => ({ betaZodOutputFormat: () => ({}) }));

// A small stand-in for the database: one table of flags and one profile.
type Row = Record<string, unknown>;
const db: { flags: Row[]; failRead: boolean } = { flags: [], failRead: false };
jest.mock('@/app/lib/supabase', () => {
  const flagsTable = () => {
    const filters: ((r: Row) => boolean)[] = [];
    let patch: Row | null = null;
    const run = () => {
      if (db.failRead) return { data: null, error: { code: '42P01' } };
      const hits = db.flags.filter((r) => filters.every((f) => f(r)));
      if (patch) hits.forEach((r) => Object.assign(r, patch));
      return { data: hits, error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
      order: () => q,
      limit: () => q,
      maybeSingle: async () => {
        const r = run();
        return { data: r.data?.[0] ?? null, error: r.error };
      },
      update: (p: Row) => ((patch = p), q),
      insert: async (r: Row) => {
        if (db.flags.some((f) => f.wallet_address === r.wallet_address && f.status !== 'cleared')) {
          return { error: { code: '23505' } };
        }
        db.flags.push({ id: `flag-${db.flags.length + 1}`, uploads: 0, ...r });
        return { error: null };
      },
      then: (ok: (v: unknown) => unknown) => Promise.resolve(run()).then(ok),
    };
    return q;
  };
  const profileTable = () => {
    const q: Record<string, unknown> = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () => ({
        data: { full_name: 'Ada Obi', address_street: '12 Marina Road', address_country: 'NG' },
        error: null,
      }),
    };
    return q;
  };
  return {
    supabaseAdmin: {
      from: (t: string) => (t === 'address_rechecks' ? flagsTable() : profileTable()),
    },
  };
});

import {
  isAccountOnHold,
  judgeReplacement,
  openRecheck,
  recheckHours,
  recheckState,
  reviewBillAfterUpgrade,
  type RecheckRow,
} from '@/app/lib/address-recheck';
import { addressAppearsIn, compareBill, type BillReading } from '@/app/lib/document-check';

const WALLET = '0xAbC0000000000000000000000000000000000001';
const file = { bytes: Buffer.from('x'), contentType: 'image/jpeg' };
const upgrade = {
  walletAddress: WALLET,
  documentPath: 'tier3/x/bill.jpg',
  ...file,
  typed: { streetAddress: '12 Marina Road', country: 'NG' },
};
const read = (flags: string[]) => ({ status: 'read', checkedAt: 'now', flags, matches: [] });

const now = new Date('2026-12-16T12:00:00Z');
const bill: BillReading = {
  is_utility_bill: true,
  legible: true,
  account_holder_name: 'OBI ADA',
  service_address: 'No. 12, Marina Rd Road, Lagos Island, Lagos',
  issuer: 'Ikeja Electric',
  issue_date: '2026-11-20',
  country: 'NG',
  signs_of_alteration: null,
};
const account = { verifiedName: 'Ada Obi', streetAddress: '12 Marina Road', country: 'NG' };

beforeEach(() => {
  db.flags = [];
  db.failRead = false;
  checkUtilityBill.mockReset();
  delete process.env.ADDRESS_RECHECK_HOURS;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('compareBill', () => {
  it("raises nothing for a recent bill in the user's name at the address entered", () => {
    expect(compareBill(bill, account, now).flags).toEqual([]);
  });
  it("flags another person's name, another address, an old bill and the wrong kind of document", () => {
    const flags = compareBill(
      {
        ...bill,
        is_utility_bill: false,
        account_holder_name: 'John Smith',
        service_address: '4 Allen Avenue, Ikeja',
        issue_date: '2026-05-01',
      },
      account,
      now,
    ).flags.join(' ');
    expect(flags).toMatch(/not the name on the verified identity/);
    expect(flags).toMatch(/address on the bill differs/);
    expect(flags).toMatch(/more than three months old/);
    expect(flags).toMatch(/does not look like a utility bill/);
  });
  it('flags a bill with no date, a future date, or from another country', () => {
    expect(compareBill({ ...bill, issue_date: null }, account, now).flags.join()).toMatch(
      /No issue date/,
    );
    expect(compareBill({ ...bill, issue_date: '2027-03-01' }, account, now).flags.join()).toMatch(
      /future/,
    );
    expect(compareBill({ ...bill, country: 'KE' }, account, now).flags.join()).toMatch(
      /from KE, not NG/,
    );
  });
  it('matches addresses on their words, whatever the punctuation', () => {
    expect(addressAppearsIn('12 Marina Road', 'NO 12, MARINA ROAD, LAGOS')).toBe(true);
    expect(addressAppearsIn('12 Marina Road', '14 Broad Street, Lagos')).toBe(false);
  });
});

describe('recheckState', () => {
  const at = (h: number) => new Date(now.getTime() + h * 3_600_000).toISOString();
  it('is a flag until the deadline and a hold after it', () => {
    expect(recheckState({ status: 'flagged', deadline: at(1) }, now)).toBe('flagged');
    expect(recheckState({ status: 'flagged', deadline: at(-1) }, now)).toBe('blocked');
  });
  it('does not hold an account whose replacement is waiting for staff', () => {
    expect(recheckState({ status: 'submitted', deadline: at(-5) }, now)).toBe('submitted');
  });
  it("holds on staff's word and is nothing once cleared or absent", () => {
    expect(recheckState({ status: 'blocked', deadline: at(5) }, now)).toBe('blocked');
    expect(recheckState({ status: 'cleared', deadline: at(-5) }, now)).toBe('none');
    expect(recheckState(null, now)).toBe('none');
  });
  it('gives 24 hours unless the server says otherwise', () => {
    expect(recheckHours()).toBe(24);
    process.env.ADDRESS_RECHECK_HOURS = '6';
    expect(recheckHours()).toBe(6);
    process.env.ADDRESS_RECHECK_HOURS = '0';
    expect(recheckHours()).toBe(24);
  });
});

describe('after the upgrade', () => {
  it('opens no flag for a clean bill, an unread bill, or when the reader is off', async () => {
    for (const result of [
      read([]),
      { status: 'failed', flags: ['x'], matches: [] },
      { status: 'not_configured', flags: [], matches: [] },
    ]) {
      checkUtilityBill.mockResolvedValue(result);
      await reviewBillAfterUpgrade(upgrade);
    }
    expect(db.flags).toHaveLength(0);
  });

  it('opens one flag with a deadline for a doubted bill, and the account is not yet held', async () => {
    checkUtilityBill.mockResolvedValue(read(['The bill is more than three months old.']));
    await reviewBillAfterUpgrade(upgrade);
    await reviewBillAfterUpgrade(upgrade);
    expect(db.flags).toHaveLength(1);
    const hours = (new Date(db.flags[0].deadline as string).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    expect(await isAccountOnHold(WALLET)).toBe(false);
  });

  it('holds the account once the deadline has passed', async () => {
    checkUtilityBill.mockResolvedValue(read(['x']));
    await reviewBillAfterUpgrade(upgrade);
    db.flags[0].deadline = new Date(Date.now() - 1000).toISOString();
    expect(await isAccountOnHold(WALLET)).toBe(true);
    expect(await isAccountOnHold(WALLET.toLowerCase())).toBe(true);
  });

  it('does nothing at all while no key is set', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    checkUtilityBill.mockResolvedValue(read(['x']));
    await reviewBillAfterUpgrade(upgrade);
    expect(checkUtilityBill).not.toHaveBeenCalled();
    expect(db.flags).toHaveLength(0);
  });

  it('never throws, whatever the reader does', async () => {
    checkUtilityBill.mockRejectedValue(new Error('boom'));
    await expect(reviewBillAfterUpgrade(upgrade)).resolves.toBeUndefined();
  });

  it('does not hold anyone when the record cannot be read, and never holds guests', async () => {
    db.failRead = true;
    expect(await isAccountOnHold(WALLET)).toBe(false);
    expect(await isAccountOnHold('guest')).toBe(false);
    expect(await isAccountOnHold(null)).toBe(false);
  });
});

describe('a replacement bill', () => {
  const flagged = async () => {
    checkUtilityBill.mockResolvedValue(read(['x']));
    await reviewBillAfterUpgrade(upgrade);
    db.flags[0].deadline = new Date(Date.now() - 1000).toISOString();
    return (await openRecheck(WALLET)) as RecheckRow;
  };

  it('clears the flag and lifts a lapsed-deadline hold when it reads clean', async () => {
    const row = await flagged();
    checkUtilityBill.mockResolvedValue(read([]));
    expect(await judgeReplacement(row, WALLET, file, 'p2')).toEqual({ outcome: 'cleared' });
    expect(await isAccountOnHold(WALLET)).toBe(false);
    expect(db.flags[0].status).toBe('cleared');
  });

  it('keeps the flag, the deadline and the hold when it is still wrong', async () => {
    const row = await flagged();
    const deadline = db.flags[0].deadline;
    checkUtilityBill.mockResolvedValue(read(['still wrong']));
    expect(await judgeReplacement(row, WALLET, file, 'p2')).toEqual({
      outcome: 'still_flagged',
      flags: ['still wrong'],
    });
    expect(db.flags[0].deadline).toBe(deadline);
    expect(db.flags[0].uploads).toBe(1);
    expect(await isAccountOnHold(WALLET)).toBe(true);
  });

  it('passes to staff, without a hold, when the reader cannot judge it', async () => {
    const row = await flagged();
    checkUtilityBill.mockResolvedValue({ status: 'failed', flags: ['x'], matches: [] });
    expect(await judgeReplacement(row, WALLET, file, 'p2')).toEqual({ outcome: 'awaiting_staff' });
    expect(await isAccountOnHold(WALLET)).toBe(false);
  });

  it('does not lift a hold that staff placed, even when it reads clean', async () => {
    const row = await flagged();
    db.flags[0].status = 'blocked';
    checkUtilityBill.mockResolvedValue(read([]));
    expect(await judgeReplacement({ ...row, status: 'blocked' }, WALLET, file, 'p2')).toEqual({
      outcome: 'awaiting_staff',
    });
    expect(await isAccountOnHold(WALLET)).toBe(true);
  });
});
