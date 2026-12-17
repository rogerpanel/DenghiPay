/**
 * Comparing two spellings of a person's name.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 */
const letters = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** Personal names compared as sets of words, so order and commas do not matter. */
export function samePersonName(a: string, b: string): boolean {
  const words = (s: string) =>
    letters(s)
      .replace(/[^a-z\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1)
      .sort();
  const x = words(a);
  const y = words(b);
  if (x.length < 2 || y.length < 2) return false;
  const [small, large] = x.length <= y.length ? [x, y] : [y, x];
  return small.every((w) => large.includes(w));
}
