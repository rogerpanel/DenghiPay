/**
 * Tier 4 (business) applications: what both routes share.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 */
export const BUSINESS_TABLE = 'business_verifications';
export const BUSINESS_TIER = 4;
/** The tier an account must hold before it can apply. */
export const BUSINESS_PREREQUISITE_TIER = 3;
/** Applications one account may make in total, refused ones included. */
export const MAX_BUSINESS_APPLICATIONS = 5;
export const MAX_BUSINESS_FILE_BYTES = 5 * 1024 * 1024;

export type BusinessStatus = 'pending' | 'approved' | 'rejected';

export interface BusinessApplicationRow {
  id: string;
  wallet_address: string;
  legal_name: string;
  registration_number: string;
  country: string;
  director_name: string;
  document_path: string;
  status: BusinessStatus;
  submitted_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
  review_note: string | null;
}

/**
 * The file type, read from the file's first bytes rather than from the name
 * or the type the browser claims. Null for anything else.
 */
export function sniffDocumentType(bytes: Uint8Array): { ext: string; contentType: string } | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x25, 0x50, 0x44, 0x46)) return { ext: 'pdf', contentType: 'application/pdf' };
  if (starts(0xff, 0xd8, 0xff)) return { ext: 'jpg', contentType: 'image/jpeg' };
  if (starts(0x89, 0x50, 0x4e, 0x47)) return { ext: 'png', contentType: 'image/png' };
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: 'webp', contentType: 'image/webp' };
  }
  return null;
}

/** Trims, collapses spaces, and refuses control characters. Null if unusable. */
export function cleanText(value: unknown, min: number, max: number): string | null {
  if (typeof value !== 'string') return null;
  const s = value.replace(/\s+/g, ' ').trim();
  if (s.length < min || s.length > max) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}
