/**
 * Sanctions and politically-exposed-person screening of senders, through Dojah.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 *
 * Docs: https://docs.dojah.io/api-reference/aml-background/aml-screening
 *
 * An identified account (tier 2 or higher) is screened by name and date of
 * birth the first time it sends money, and again every
 * SANCTIONS_RESCREEN_DAYS. The newest row in `sanctions_screenings` is the
 * account's state:
 *
 *   clear    nothing found
 *   review   a politically exposed person, warning-list or weaker match:
 *            staff are shown it, the account keeps working
 *   hold     a sanctions-list match: the account cannot send until staff decide
 *   cleared  staff judged a match to be a different person
 *   blocked  staff confirmed the match
 *
 * Modes (SANCTIONS_SCREENING): "enforce" holds accounts and refuses to let an
 * unscreened account send when the check cannot be made; "monitor" screens and
 * records only; "off" does nothing. Unset, it is "enforce" against Dojah's
 * live service and "monitor" against its sandbox, whose matches are invented.
 */
import { supabaseAdmin } from '@/app/lib/supabase';
import { dojahIdentityConfigured, dojahIsSandbox } from '@/app/lib/dojah-identity';

export const SCREENING_TABLE = 'sanctions_screenings';
export type ScreeningStatus = 'clear' | 'review' | 'hold' | 'cleared' | 'blocked';
export type ScreeningMode = 'off' | 'monitor' | 'enforce';

export const UNDER_REVIEW_MESSAGE =
  'Your account is under review, so this transfer cannot be made right now. Please contact support.';
export const CHECK_UNAVAILABLE_MESSAGE =
  'We could not complete a required check just now. Please try again in a few minutes.';

export interface ScreeningRow {
  id: string;
  wallet_address: string;
  status: ScreeningStatus;
  match_status: string | null;
  risk_level: string | null;
  sanctions_hits: number;
  pep_hits: number;
  other_hits: number;
  summary: ScreeningHit[];
  sandbox: boolean;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  note: string | null;
}

/** What staff need to judge a match; articles and long texts are left out. */
export interface ScreeningHit {
  kind: 'sanctions' | 'pep' | 'other';
  sourceType: string;
  names: string[];
  countries: string[];
  datesOfBirth: string[];
  positions: string[];
  strength: string | null;
}

export function screeningMode(): ScreeningMode {
  if (!dojahIdentityConfigured()) return 'off';
  const set = (process.env.SANCTIONS_SCREENING ?? '').trim().toLowerCase();
  if (set === 'off' || set === 'monitor') return set;
  // The sandbox's people and matches are invented: nobody is held on them.
  if (dojahIsSandbox()) return 'monitor';
  return 'enforce';
}

export function rescreenDays(): number {
  const n = Number(process.env.SANCTIONS_RESCREEN_DAYS);
  return Number.isFinite(n) && n >= 1 && n <= 365 ? n : 30;
}

const note = (outcome: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ feature: 'kyc', step: 'sanctions_screening', outcome, ...extra }));

const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v : v == null ? [] : [v])
    .filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    .slice(0, 5)
    .map((x) => x.slice(0, 120));

/** Reduces Dojah's answer to counts and the few fields staff need. Pure. */
export function readScreening(entity: Record<string, unknown>): {
  matchStatus: string | null;
  riskLevel: string | null;
  sanctions: number;
  pep: number;
  other: number;
  hits: ScreeningHit[];
} {
  const results = Array.isArray(entity.results)
    ? (entity.results as Record<string, unknown>[])
    : [];
  const hits: ScreeningHit[] = [];
  for (const r of results) {
    if (!r || typeof r !== 'object' || r.match === false) continue;
    const sourceType = typeof r.source_type === 'string' ? r.source_type : '';
    // News articles are not list entries; they are not screened for here.
    if (/adverse|media/i.test(sourceType)) continue;
    const kind = /sanction/i.test(sourceType)
      ? 'sanctions'
      : /pep/i.test(sourceType)
        ? 'pep'
        : 'other';
    hits.push({
      kind,
      sourceType: sourceType.slice(0, 40),
      names: list(r.name),
      countries: list(r.country),
      datesOfBirth: list(r.date_of_birth),
      positions: list(r.positions),
      strength: typeof r.match_strength === 'string' ? r.match_strength.slice(0, 40) : null,
    });
  }
  const count = (k: ScreeningHit['kind']) => hits.filter((h) => h.kind === k).length;
  return {
    matchStatus: typeof entity.match_status === 'string' ? entity.match_status : null,
    riskLevel: typeof entity.risk_level === 'string' ? entity.risk_level : null,
    sanctions: count('sanctions'),
    pep: count('pep'),
    other: count('other'),
    // Sanctions first: they are what the reviewer must see.
    hits: [...hits]
      .sort((a, b) => (a.kind === 'sanctions' ? -1 : 0) - (b.kind === 'sanctions' ? -1 : 0))
      .slice(0, 15),
  };
}

/** The decision that follows from a reading. Pure. */
export function decideScreening(
  reading: ReturnType<typeof readScreening>,
  previouslyClearedByStaff: boolean,
): ScreeningStatus {
  if (reading.sanctions > 0) return previouslyClearedByStaff ? 'review' : 'hold';
  if (reading.pep > 0 || reading.other > 0) return 'review';
  return 'clear';
}

class ScreeningUnavailable extends Error {}

async function callDojah(
  name: string,
  dateOfBirth: string | null,
): Promise<Record<string, unknown>> {
  const base = (process.env.DOJAH_BASE_URL || 'https://api.dojah.io').replace(/\/+$/, '');
  const threshold = Number(process.env.SANCTIONS_MATCH_THRESHOLD);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  // Dojah takes the date day first.
  const dob =
    dateOfBirth && /^\d{4}-\d{2}-\d{2}/.test(dateOfBirth)
      ? `${dateOfBirth.slice(8, 10)}-${dateOfBirth.slice(5, 7)}-${dateOfBirth.slice(0, 4)}`
      : undefined;
  try {
    const res = await fetch(`${base}/api/v2/aml/screening`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        AppId: process.env.DOJAH_APP_ID as string,
        Authorization: process.env.DOJAH_SECRET_KEY as string,
      },
      body: JSON.stringify({
        schema: 'individual',
        unique_reference: crypto.randomUUID(),
        properties: { names: name, ...(dob ? { date_of_birth: dob } : {}), id_number: '' },
        screening_options: {
          pep_check: true,
          sanction: true,
          adverse_media_check: false,
          watchlists: [],
          match_threshold:
            Number.isFinite(threshold) && threshold > 0 && threshold <= 1 ? threshold : 0.85,
        },
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new ScreeningUnavailable(String(res.status));
    const json = (await res.json()) as { entity?: Record<string, unknown> };
    if (!json?.entity || typeof json.entity !== 'object') throw new ScreeningUnavailable('shape');
    return json.entity;
  } catch (error) {
    if (error instanceof ScreeningUnavailable) throw error;
    throw new ScreeningUnavailable('network');
  } finally {
    clearTimeout(timer);
  }
}

async function latestRows(walletAddress: string): Promise<ScreeningRow[]> {
  const { data, error } = await supabaseAdmin
    .from(SCREENING_TABLE)
    .select('*')
    .eq('wallet_address', walletAddress.toLowerCase())
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) throw Object.assign(new Error('screening_read_failed'), { code: error.code });
  return (data ?? []) as ScreeningRow[];
}

export type ScreeningGate =
  | { allowed: true }
  | { allowed: false; status: 403 | 503; message: string };

/**
 * Whether this account may send money as far as screening is concerned,
 * screening it first when that is due. Never throws.
 */
export async function screeningGate(
  walletAddress: string | null | undefined,
): Promise<ScreeningGate> {
  const mode = screeningMode();
  if (mode === 'off' || !walletAddress || walletAddress === 'guest') return { allowed: true };
  const enforce = mode === 'enforce';
  const refuse = (status: 403 | 503, message: string): ScreeningGate =>
    enforce ? { allowed: false, status, message } : { allowed: true };

  try {
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('user_kyc_profiles')
      .select('tier, full_name, date_of_birth')
      .ilike('wallet_address', walletAddress)
      .maybeSingle();
    if (profileError) throw Object.assign(new Error('profile'), { code: profileError.code });
    // Unidentified accounts have no name to screen; their limits are tier 0 and 1.
    if (!profile || Number(profile.tier ?? 0) < 2) return { allowed: true };

    const rows = await latestRows(walletAddress);
    const latest = rows[0] ?? null;
    if (latest && (latest.status === 'hold' || latest.status === 'blocked')) {
      return refuse(403, UNDER_REVIEW_MESSAGE);
    }
    const ageDays = latest
      ? (Date.now() - new Date(latest.created_at).getTime()) / 86_400_000
      : Infinity;
    if (latest && ageDays < rescreenDays()) return { allowed: true };

    const name = typeof profile.full_name === 'string' ? profile.full_name.trim() : '';
    if (!name) {
      // Identified but nameless: nothing to screen. Against the live service
      // that should not happen, and the account does not send until it is fixed.
      note('no_name', { mode });
      return refuse(403, UNDER_REVIEW_MESSAGE);
    }

    let entity: Record<string, unknown>;
    try {
      entity = await callDojah(name, (profile.date_of_birth as string | null) ?? null);
    } catch (error) {
      note('unavailable', {
        mode,
        reason: (error as Error).message,
        screened_before: Boolean(latest),
      });
      // An account screened before keeps working through an outage; one never
      // screened does not send until the check can be made.
      return latest ? { allowed: true } : refuse(503, CHECK_UNAVAILABLE_MESSAGE);
    }

    const reading = readScreening(entity);
    const status = decideScreening(
      reading,
      rows.some((r) => r.status === 'cleared'),
    );
    const { error: insertError } = await supabaseAdmin.from(SCREENING_TABLE).insert({
      wallet_address: walletAddress.toLowerCase(),
      status,
      match_status: reading.matchStatus,
      risk_level: reading.riskLevel,
      sanctions_hits: reading.sanctions,
      pep_hits: reading.pep,
      other_hits: reading.other,
      summary: reading.hits,
      sandbox: dojahIsSandbox(),
    });
    if (insertError) {
      note('error', { stage: 'insert', code: insertError.code, mode });
      // A result that cannot be recorded is not relied on.
      return status === 'hold'
        ? refuse(403, UNDER_REVIEW_MESSAGE)
        : latest
          ? { allowed: true }
          : refuse(503, CHECK_UNAVAILABLE_MESSAGE);
    }
    note(status, { mode, sanctions: reading.sanctions, pep: reading.pep, other: reading.other });
    return status === 'hold' ? refuse(403, UNDER_REVIEW_MESSAGE) : { allowed: true };
  } catch (error) {
    note('error', { stage: 'gate', code: (error as { code?: string }).code, mode });
    return refuse(503, CHECK_UNAVAILABLE_MESSAGE);
  }
}
