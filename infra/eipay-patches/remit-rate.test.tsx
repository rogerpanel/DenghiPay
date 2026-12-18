/**
 * @jest-environment jsdom
 *
 * Tests for the cross-border rate change in apply.mjs (the amount Paycrest is
 * asked about). Run inside a patched eipay checkout by infra/eipay-patches/test.sh.
 */
import { renderHook, waitFor } from '@testing-library/react';

const fetchRate = jest.fn();
jest.mock('@/app/api/aggregator', () => ({
  fetchRate: (...args: unknown[]) => fetchRate(...args),
}));
jest.mock('@/app/lib/flow-resolver', () => ({
  resolveTransactionFlow: () => ({ flow: 'remit' }),
}));
jest.mock('@/app/utils', () => ({
  normalizeNetworkForRateFetch: (n: string) => n,
}));

import { useUnifiedRate } from '@/app/hooks/useUnifiedRate';

const NGN = { id: 'fiat-ngn', symbol: 'NGN' } as any;
const TZS = { id: 'fiat-tzs', symbol: 'TZS' } as any;

/** Paycrest as it was on 15 Dec: shillings paid out for small amounts only. */
const paycrest = async ({ amount, currency, side }: any) => {
  if (side === 'buy' && currency === 'NGN') return { data: 1500 };
  if (side === 'sell' && currency === 'TZS') {
    if (amount > 50)
      throw new Error(
        `no provider available for USDC to TZS conversion with amount ${amount} on base`,
      );
    return { data: 2700 };
  }
  throw new Error('unexpected quote');
};

beforeEach(() => {
  fetchRate.mockReset();
  fetchRate.mockImplementation(paycrest);
});

it('prices ₦3,000 to Tanzania at the 2 USDC it is, and gets a rate', async () => {
  const { result } = renderHook(() =>
    useUnifiedRate({ sourceAsset: NGN, destAsset: TZS, amountSent: 3000 }),
  );
  await waitFor(() => expect(result.current.rate).toBeGreaterThan(0));
  expect(result.current.rate).toBeCloseTo(2700 / 1500);
  expect(result.current.rateError).toBeNull();
  const amounts = fetchRate.mock.calls.map(([q]) => q.amount);
  expect(amounts).toEqual([5, 5, 2, 2]);
  expect(amounts).not.toContain(100);
});

it('an amount no provider takes still ends with no rate and Paycrest’s reason', async () => {
  const { result } = renderHook(() =>
    useUnifiedRate({ sourceAsset: NGN, destAsset: TZS, amountSent: 150000 }),
  );
  await waitFor(() => expect(result.current.rateError).toMatch(/no provider available/));
  expect(result.current.rate).toBe(0);
});

it('with nothing typed, the small quote is the rate', async () => {
  const { result } = renderHook(() => useUnifiedRate({ sourceAsset: NGN, destAsset: TZS }));
  await waitFor(() => expect(result.current.rate).toBeGreaterThan(0));
  expect(fetchRate.mock.calls.map(([q]) => q.amount)).toEqual([5, 5]);
});
