// Tier 4 (business) limits. Run by infra/eipay-patches/test.sh against the
// patched eipay source.
import {
  MAX_KYC_TIER,
  getKycTierLimit,
  getKycMonthlyLimitsRecord,
} from '@/app/lib/kyc-tier-limits';

describe('tier 4 (business) limit', () => {
  afterEach(() => {
    delete process.env.NEXT_PUBLIC_KYC_TIER_3_MONTHLY;
    delete process.env.NEXT_PUBLIC_KYC_TIER_4_MONTHLY;
  });

  it('is the highest tier', () => {
    expect(MAX_KYC_TIER).toBe(4);
  });

  it('reads its cap from the setting', () => {
    process.env.NEXT_PUBLIC_KYC_TIER_4_MONTHLY = '500000';
    expect(getKycTierLimit(4)).toEqual({ monthly: 500000, unlimited: false });
    expect(getKycMonthlyLimitsRecord()[4]).toBe(500000);
  });

  it('is never unlimited, whatever the setting says', () => {
    process.env.NEXT_PUBLIC_KYC_TIER_4_MONTHLY = 'unlimited';
    const limit = getKycTierLimit(4);
    expect(limit.unlimited).toBe(false);
    expect(limit.monthly).toBe(getKycTierLimit(3).monthly);
  });

  it('gives no more than the unconfigured tier 3 when it is not set', () => {
    expect(getKycTierLimit(4).monthly).toBe(getKycTierLimit(3).monthly);
  });
});
