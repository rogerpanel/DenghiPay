/**
 * Second look at a tier 3 utility bill.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 *
 * The address provider's approval raises the account to tier 3 as before.
 * The bill is then read automatically; if something on it does not fit the
 * account, the upgrade stands but the account is flagged: the user is asked
 * for the right bill within a set number of hours, staff see the flag, and if
 * the time runs out the account can no longer send money until a good bill
 * arrives or staff clear it.
 */
import { supabaseAdmin } from '@/app/lib/supabase';
import {
  checkUtilityBill,
  documentCheckConfigured,
  type AddressForm,
  type BillCheck,
} from '@/app/lib/document-check';

export const RECHECK_TABLE = 'address_rechecks';
export const KYC_BUCKET = process.env.KYC_DOCUMENTS_BUCKET || 'kyc-documents';
/** Replacement bills one flag accepts before only staff can settle it. */
export const MAX_REPLACEMENT_UPLOADS = 5;
export const BLOCKED_MESSAGE =
  'Your account is on hold because the proof of address we asked for was not provided in time. Upload a valid utility bill from your profile, or contact support.';

/**
 * flagged   → the user has until `deadline` to send the right bill
 * submitted → a replacement arrived that the reader could not judge; staff decide
 * blocked   → staff put the account on hold
 * cleared   → settled; kept as the record
 */
export type RecheckStatus = 'flagged' | 'submitted' | 'blocked' | 'cleared';
export const OPEN_STATUSES: RecheckStatus[] = ['flagged', 'submitted', 'blocked'];

export interface RecheckRow {
  id: string;
  wallet_address: string;
  status: RecheckStatus;
  flags: string[];
  document_path: string | null;
  document_check: BillCheck | null;
  deadline: string;
  uploads: number;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  note: string | null;
}

/** Hours the user is given; ADDRESS_RECHECK_HOURS on the server, 24 if unset. */
export function recheckHours(): number {
  const n = Number(process.env.ADDRESS_RECHECK_HOURS);
  return Number.isFinite(n) && n >= 1 && n <= 720 ? n : 24;
}

/** What the row means right now: a flag whose time has run out is a hold. */
export function recheckState(
  row: Pick<RecheckRow, 'status' | 'deadline'> | null,
  now: Date = new Date(),
): 'none' | 'flagged' | 'submitted' | 'blocked' {
  if (!row || row.status === 'cleared') return 'none';
  if (row.status === 'blocked') return 'blocked';
  if (row.status === 'submitted') return 'submitted';
  return new Date(row.deadline).getTime() <= now.getTime() ? 'blocked' : 'flagged';
}

const note = (outcome: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ feature: 'kyc', step: 'address_recheck', outcome, ...extra }));

export async function openRecheck(walletAddress: string): Promise<RecheckRow | null> {
  const { data, error } = await supabaseAdmin
    .from(RECHECK_TABLE)
    .select('*')
    .eq('wallet_address', walletAddress.toLowerCase())
    .in('status', OPEN_STATUSES)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw Object.assign(new Error('recheck_read_failed'), { code: error.code });
  return (data as RecheckRow | null) ?? null;
}

/**
 * Whether the account may not send money. If the record cannot be read (the
 * table not yet created, the database briefly away) the answer is "not
 * blocked": a fault here must not stop every transfer on the site.
 */
export async function isAccountOnHold(walletAddress: string | null | undefined): Promise<boolean> {
  if (!walletAddress || walletAddress === 'guest') return false;
  try {
    return recheckState(await openRecheck(walletAddress)) === 'blocked';
  } catch (error) {
    note('error', { stage: 'hold_read', code: (error as { code?: string }).code });
    return false;
  }
}

async function accountForm(
  walletAddress: string,
  typed?: Partial<AddressForm>,
): Promise<AddressForm> {
  const { data } = await supabaseAdmin
    .from('user_kyc_profiles')
    .select('full_name, address_street, address_country')
    .eq('wallet_address', walletAddress)
    .maybeSingle();
  return {
    verifiedName: (data?.full_name as string | null) ?? null,
    streetAddress: typed?.streetAddress ?? (data?.address_street as string | null) ?? null,
    houseNumber: typed?.houseNumber ?? null,
    country: typed?.country ?? (data?.address_country as string | null) ?? '',
  };
}

/**
 * Called once the address provider has approved a bill and the account is on
 * tier 3. Reads the bill and opens a flag if something does not fit. Never
 * throws and never changes the tier.
 */
export async function reviewBillAfterUpgrade(input: {
  walletAddress: string;
  documentPath: string;
  bytes: Buffer;
  contentType: string;
  typed: Partial<AddressForm>;
}): Promise<void> {
  if (!documentCheckConfigured()) return;
  try {
    const check = await checkUtilityBill(
      { bytes: input.bytes, contentType: input.contentType },
      await accountForm(input.walletAddress, input.typed),
    );
    if (check.status === 'not_configured') return;
    if (check.status !== 'read') {
      note('not_read', { reason: check.status });
      return;
    }
    if (check.flags.length === 0) {
      note('clean');
      return;
    }
    const deadline = new Date(Date.now() + recheckHours() * 3_600_000).toISOString();
    const { error } = await supabaseAdmin.from(RECHECK_TABLE).insert({
      wallet_address: input.walletAddress.toLowerCase(),
      status: 'flagged',
      flags: check.flags,
      document_path: input.documentPath,
      document_check: check,
      deadline,
    });
    // 23505: a flag is already open for this account.
    if (error && error.code !== '23505') {
      note('error', { stage: 'insert', code: error.code });
      return;
    }
    note('flagged', { points: check.flags.length, hours: recheckHours() });
  } catch {
    note('error', { stage: 'unexpected' });
  }
}

export type ReplacementOutcome =
  | { outcome: 'cleared' }
  | { outcome: 'still_flagged'; flags: string[] }
  | { outcome: 'awaiting_staff' };

/** A replacement bill from the user, already stored at `documentPath`. */
export async function judgeReplacement(
  row: RecheckRow,
  walletAddress: string,
  file: { bytes: Buffer; contentType: string },
  documentPath: string,
): Promise<ReplacementOutcome> {
  const check = await checkUtilityBill(file, await accountForm(walletAddress));
  const base = { document_path: documentPath, document_check: check, uploads: row.uploads + 1 };

  // Staff's hold is lifted only by staff; the new bill is kept for them.
  if (row.status === 'blocked') {
    await supabaseAdmin.from(RECHECK_TABLE).update(base).eq('id', row.id);
    note('replacement_kept_for_staff');
    return { outcome: 'awaiting_staff' };
  }
  if (check.status !== 'read') {
    await supabaseAdmin
      .from(RECHECK_TABLE)
      .update({ ...base, status: 'submitted' })
      .eq('id', row.id);
    note('replacement_awaiting_staff', { reason: check.status });
    return { outcome: 'awaiting_staff' };
  }
  if (check.flags.length === 0) {
    await supabaseAdmin
      .from(RECHECK_TABLE)
      .update({
        ...base,
        status: 'cleared',
        flags: [],
        resolved_at: new Date().toISOString(),
        resolved_by: 'automatic reading of a replacement bill',
      })
      .eq('id', row.id);
    note('cleared_by_replacement');
    return { outcome: 'cleared' };
  }
  await supabaseAdmin
    .from(RECHECK_TABLE)
    .update({ ...base, status: 'flagged', flags: check.flags })
    .eq('id', row.id);
  note('replacement_still_flagged', { points: check.flags.length });
  return { outcome: 'still_flagged', flags: check.flags };
}
