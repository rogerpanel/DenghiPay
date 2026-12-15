// The company's fee on wallet payouts. Run by infra/eipay-patches/test.sh.
import { getPayoutFeeConfig, payoutFee, payoutFeeUnits } from '@/app/lib/payout-fee';

const WALLET = '0xb908202F03A4a826C7c1D72dc63DbA0d86A6b66D';
const set = (percent?: string, recipient?: string) => {
  delete process.env.NEXT_PUBLIC_PAYOUT_FEE_PERCENT;
  delete process.env.NEXT_PUBLIC_PAYOUT_FEE_RECIPIENT;
  if (percent !== undefined) process.env.NEXT_PUBLIC_PAYOUT_FEE_PERCENT = percent;
  if (recipient !== undefined) process.env.NEXT_PUBLIC_PAYOUT_FEE_RECIPIENT = recipient;
};

afterEach(() => set());

describe('payout fee', () => {
  it('charges nothing unless both settings are present and sound', () => {
    for (const [p, r] of [
      [undefined, undefined],
      ['1.125', undefined],
      [undefined, WALLET],
      ['1.125', '0x123'],
      ['1.125', '0x0000000000000000000000000000000000000000'],
      ['0', WALLET],
      ['-1', WALLET],
      ['abc', WALLET],
      ['1e2', WALLET],
      ['5.01', WALLET],
    ] as const) {
      set(p, r);
      expect(getPayoutFeeConfig()).toBeNull();
      expect(payoutFeeUnits(BigInt(100_000_000))).toBe(BigInt(0));
      expect(payoutFee(100)).toBe(0);
    }
  });

  it('takes 1.125 % of the amount, to the wallet set', () => {
    set('1.125', WALLET);
    expect(getPayoutFeeConfig()?.recipient).toBe(WALLET);
    // 100 USDT (6 decimals) → 1.125 USDT
    expect(payoutFeeUnits(BigInt(100_000_000))).toBe(BigInt(1_125_000));
    expect(payoutFee(100)).toBe(1.125);
    // 2,000 USDT → 22.5
    expect(payoutFee(2000)).toBe(22.5);
  });

  it('rounds down in token units and never charges on nothing', () => {
    set('1.125', WALLET);
    expect(payoutFeeUnits(BigInt(1))).toBe(BigInt(0));
    expect(payoutFeeUnits(BigInt(0))).toBe(BigInt(0));
    expect(payoutFee(0)).toBe(0);
  });
});
