/**
 * Several saved bank accounts per user and currency, one of them the default.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 * Needs infra/eipay-patches/sql/refund_accounts_multiple.sql.
 *
 * The default is the account an order uses. Every account passed the same
 * name check against the verified identity when it was saved.
 */
import { supabaseAdmin } from '@/app/lib/supabase';

export const MAX_REFUND_ACCOUNTS_PER_CURRENCY = 5;
const TABLE = 'refund_accounts';

export interface RefundAccountRow {
  id: string;
  currency: string;
  institution: string;
  institution_code: string;
  account_identifier: string;
  account_name: string;
  is_default?: boolean | null;
  updated_at?: string | null;
}

export function mapRefundAccount(row: RefundAccountRow) {
  return {
    id: row.id,
    currency: row.currency,
    institutionCode: row.institution_code,
    institutionName: row.institution,
    accountName: row.account_name,
    accountNumber: row.account_identifier,
    isDefault: row.is_default !== false,
  };
}

/** The user's accounts for a currency: the default first, then the newest. */
export async function listRefundAccounts(
  walletAddress: string,
  currency: string,
): Promise<RefundAccountRow[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLE)
    .select('*')
    .eq('normalized_wallet_address', walletAddress)
    .eq('currency', currency);
  if (error) {
    console.error('Supabase refund_accounts list:', error.code);
    throw error;
  }
  const rows = (data ?? []) as RefundAccountRow[];
  const explicitDefault = rows.some((r) => r.is_default === true);
  return rows
    .map((r) => ({ ...r, is_default: explicitDefault ? r.is_default === true : undefined }))
    .sort((a, b) => {
      const d = Number(b.is_default === true) - Number(a.is_default === true);
      return d !== 0 ? d : String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''));
    })
    .map((r, i) => ({ ...r, is_default: explicitDefault ? r.is_default === true : i === 0 }));
}

async function clearDefault(walletAddress: string, currency: string) {
  const { error } = await supabaseAdmin
    .from(TABLE)
    .update({ is_default: false })
    .eq('normalized_wallet_address', walletAddress)
    .eq('currency', currency)
    .eq('is_default', true);
  if (error) throw error;
}

/** True when saving this account would exceed the number allowed. */
export async function refundAccountLimitReached(
  walletAddress: string,
  currency: string,
  institutionCode: string,
  accountIdentifier: string,
): Promise<boolean> {
  const rows = await listRefundAccounts(walletAddress, currency);
  const known = rows.some(
    (r) => r.institution_code === institutionCode && r.account_identifier === accountIdentifier,
  );
  return !known && rows.length >= MAX_REFUND_ACCOUNTS_PER_CURRENCY;
}

/** Saves an account (new, or the same one again) and makes it the default. */
export async function saveRefundAccountRow(row: {
  wallet_address: string;
  normalized_wallet_address: string;
  currency: string;
  institution: string;
  institution_code: string;
  account_identifier: string;
  account_name: string;
}) {
  await clearDefault(row.normalized_wallet_address, row.currency);
  return supabaseAdmin
    .from(TABLE)
    .upsert(
      { ...row, is_default: true },
      { onConflict: 'normalized_wallet_address,currency,institution_code,account_identifier' },
    )
    .select()
    .single();
}

/** Makes one of the user's saved accounts the default. Null if it is not theirs. */
export async function selectRefundAccount(
  walletAddress: string,
  currency: string,
  id: string,
): Promise<RefundAccountRow | null> {
  const rows = await listRefundAccounts(walletAddress, currency);
  if (!rows.some((r) => r.id === id)) return null;
  await clearDefault(walletAddress, currency);
  const { data, error } = await supabaseAdmin
    .from(TABLE)
    .update({ is_default: true })
    .eq('id', id)
    .eq('normalized_wallet_address', walletAddress)
    .select()
    .single();
  if (error) throw error;
  return data as RefundAccountRow;
}

/** Removes one of the user's saved accounts. False if it is not theirs. */
export async function deleteRefundAccount(
  walletAddress: string,
  currency: string,
  id: string,
): Promise<boolean> {
  const rows = await listRefundAccounts(walletAddress, currency);
  const target = rows.find((r) => r.id === id);
  if (!target) return false;
  const { error } = await supabaseAdmin
    .from(TABLE)
    .delete()
    .eq('id', id)
    .eq('normalized_wallet_address', walletAddress);
  if (error) throw error;
  // The default was removed: the newest remaining account takes its place.
  const next = rows.find((r) => r.id !== id);
  if (target.is_default && next) {
    const { error: promoteError } = await supabaseAdmin
      .from(TABLE)
      .update({ is_default: true })
      .eq('id', next.id)
      .eq('normalized_wallet_address', walletAddress);
    if (promoteError) throw promoteError;
  }
  return true;
}
