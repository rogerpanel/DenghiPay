/**
 * The one question asked before an account creates an order or prepares a
 * wallet payout: may it send money right now?
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 */
import { BLOCKED_MESSAGE, isAccountOnHold } from '@/app/lib/address-recheck';
import { screeningGate } from '@/app/lib/sanctions-screening';

export type TransferGate = { allowed: true } | { allowed: false; status: number; message: string };

export async function transferGate(
  walletAddress: string | null | undefined,
): Promise<TransferGate> {
  // Sanctions first: it is the legal bar, and its message gives no reason.
  const screening = await screeningGate(walletAddress);
  if (!screening.allowed) return screening;
  if (await isAccountOnHold(walletAddress)) {
    return { allowed: false, status: 403, message: BLOCKED_MESSAGE };
  }
  return { allowed: true };
}
