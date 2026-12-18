/**
 * The company's fee on a wallet payout (stablecoin to bank or mobile money).
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 *
 * The gateway contract takes `amount + senderFee` from the sender and pays
 * `senderFee` to `senderFeeRecipient`. Both come from settings baked in at
 * build time:
 *
 *   NEXT_PUBLIC_PAYOUT_FEE_PERCENT    e.g. 1.125 for 1.125 %
 *   NEXT_PUBLIC_PAYOUT_FEE_RECIPIENT  the company wallet, 0x…
 *
 * If either is missing or malformed no fee is charged, so a bad setting can
 * never send money to a wrong address or take an absurd share.
 */
const MAX_PERCENT = 5;

export interface PayoutFeeConfig {
  /** Basis points: 112.5 → stored as hundredths of a basis point below. */
  rateE6: bigint;
  recipient: `0x${string}`;
}

/** Null when no fee applies. */
export function getPayoutFeeConfig(): PayoutFeeConfig | null {
  const recipient = (process.env.NEXT_PUBLIC_PAYOUT_FEE_RECIPIENT ?? '').trim();
  const percentRaw = (process.env.NEXT_PUBLIC_PAYOUT_FEE_PERCENT ?? '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(recipient) || /^0x0{40}$/.test(recipient)) return null;
  if (!/^\d+(\.\d+)?$/.test(percentRaw)) return null;
  const percent = Number(percentRaw);
  if (!Number.isFinite(percent) || percent <= 0 || percent > MAX_PERCENT) return null;
  // percent → parts per million, exact to four decimal places of a percent.
  const rateE6 = BigInt(Math.round(percent * 10_000));
  if (rateE6 <= BigInt(0)) return null;
  return { rateE6, recipient: recipient as `0x${string}` };
}

/** The fee on an amount given in the token's smallest units. */
export function payoutFeeUnits(amountUnits: bigint): bigint {
  const cfg = getPayoutFeeConfig();
  if (!cfg || amountUnits <= BigInt(0)) return BigInt(0);
  return (amountUnits * cfg.rateE6) / BigInt(1_000_000);
}

/** The same fee for an amount in whole tokens, for display and balance checks. */
export function payoutFee(amount: number): number {
  const cfg = getPayoutFeeConfig();
  if (!cfg || !(amount > 0)) return 0;
  return Math.round(((amount * Number(cfg.rateE6)) / 1_000_000) * 1e6) / 1e6;
}
