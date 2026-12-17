/**
 * Nigerian BVN and NIN verification with a selfie, through Dojah.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 *
 * Docs: https://docs.dojah.io/api-reference/individual-verification/nigeria/bvn-nin-selfie
 *       https://docs.dojah.io/api-reference/face-auth/liveness-check
 *
 * Uses the same DOJAH_BASE_URL, DOJAH_APP_ID and DOJAH_SECRET_KEY as the
 * address check. The sandbox (https://sandbox.dojah.io) answers with made-up
 * people, so nothing it returns is ever stored as a real name.
 */
export type NigerianIdType = 'BVN' | 'NIN';

const baseUrl = () => (process.env.DOJAH_BASE_URL || 'https://api.dojah.io').replace(/\/+$/, '');

export const dojahIdentityConfigured = () =>
  Boolean(process.env.DOJAH_APP_ID && process.env.DOJAH_SECRET_KEY);

/** True when the server talks to Dojah's sandbox, whose people are invented. */
export const dojahIsSandbox = () => /sandbox/i.test(baseUrl());

/** The liveness check runs unless DOJAH_LIVENESS_CHECK=0. */
export const livenessRequired = () => (process.env.DOJAH_LIVENESS_CHECK ?? '1').trim() !== '0';

/** Selfie-match score needed, 50 to 100; Dojah's own default of 90 if unset. */
export function selfieThreshold(): number {
  const n = Number(process.env.DOJAH_SELFIE_THRESHOLD);
  return Number.isFinite(n) && n >= 50 && n <= 100 ? n : 90;
}

/**
 * Why a call did not produce an answer.
 * unavailable → Dojah or the network; not the user's fault, the try is returned
 * funds       → our Dojah wallet is empty (402); same treatment, and staff must act
 * rejected    → Dojah refused the request itself (unknown number, bad image)
 */
export class DojahError extends Error {
  constructor(
    public kind: 'unavailable' | 'funds' | 'rejected',
    public status: number,
  ) {
    super(`dojah_${kind}`);
  }
}

async function post(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const timeoutMs =
    Number(process.env.DOJAH_TIMEOUT_MS) > 0 ? Number(process.env.DOJAH_TIMEOUT_MS) : 25_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(baseUrl() + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        AppId: process.env.DOJAH_APP_ID as string,
        // Sent as-is, without "Bearer", as Dojah requires.
        Authorization: process.env.DOJAH_SECRET_KEY as string,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    throw new DojahError('unavailable', 0);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 402) throw new DojahError('funds', 402);
  if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
    throw new DojahError('unavailable', res.status);
  }
  if (!res.ok) throw new DojahError('rejected', res.status);
  try {
    const json = (await res.json()) as { entity?: Record<string, unknown> };
    if (!json?.entity || typeof json.entity !== 'object') throw new Error('no entity');
    return json.entity;
  } catch {
    throw new DojahError('unavailable', res.status);
  }
}

/** Whether the picture is of a live person rather than a photo of a photo. */
export async function checkLiveness(selfieBase64: string): Promise<boolean> {
  const entity = await post('/api/v1/ml/liveness', { image: selfieBase64 });
  const liveness = entity.liveness as { liveness_check?: unknown } | undefined;
  return liveness?.liveness_check === true;
}

export interface IdentityMatch {
  match: boolean;
  /** "First Middle Last" from the register, or null if none came back. */
  fullName: string | null;
  /** YYYY-MM-DD, or null if the register's date could not be read. */
  dateOfBirth: string | null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Dojah's dates come as 1997-05-16, 10-06-1983 (day first) or 15-Apr-1985. */
export function parseRegisterDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  const pad = (n: number) => String(n).padStart(2, '0');
  const build = (y: number, m: number, d: number) =>
    y > 1900 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${pad(m)}-${pad(d)}` : null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return build(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s);
  if (m) return build(+m[3], +m[2], +m[1]);
  m = /^(\d{1,2})[-/ ]([A-Za-z]{3})[A-Za-z]*[-/ ](\d{4})$/.exec(s);
  if (m) return build(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  return null;
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Matches the selfie with the photo held for the BVN or NIN. */
export async function verifyNigerianId(
  idType: NigerianIdType,
  idNumber: string,
  selfieBase64: string,
): Promise<IdentityMatch> {
  const entity = await post(
    idType === 'BVN' ? '/api/v1/kyc/bvn/verify' : '/api/v1/kyc/nin/verify',
    {
      [idType === 'BVN' ? 'bvn' : 'nin']: idNumber,
      selfie_image: selfieBase64,
      threshold: selfieThreshold(),
    },
  );
  const selfie = entity.selfie_verification as { match?: unknown } | undefined;
  // The two registers spell their fields differently.
  const names = [
    text(entity.first_name) ?? text(entity.firstname),
    text(entity.middle_name) ?? text(entity.middlename),
    text(entity.last_name) ?? text(entity.surname),
  ].filter(Boolean);
  return {
    match: selfie?.match === true,
    fullName: names.length >= 2 ? names.join(' ') : null,
    dateOfBirth: parseRegisterDate(entity.date_of_birth ?? entity.birthdate),
  };
}
