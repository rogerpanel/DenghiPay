'use client';
/**
 * Shown on every page to a signed-in user whose utility bill was flagged:
 * what is wrong, how long they have, and where to send the right bill.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePrivy } from '@privy-io/react-auth';
import { toast } from 'sonner';

interface Recheck {
  state: 'flagged' | 'submitted' | 'blocked';
  flags: string[];
  deadline: string;
  uploadsLeft: number;
}

const MAX_FILE_BYTES = 5 * 1024 * 1024;

function timeLeft(deadline: string, now: number): string {
  const ms = new Date(deadline).getTime() - now;
  if (ms <= 0) return 'no time';
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  return hours > 0 ? `${hours} h ${minutes} min` : `${minutes} min`;
}

export default function AddressRecheckNotice() {
  const { ready, authenticated, getAccessToken } = usePrivy();
  const [recheck, setRecheck] = useState<Recheck | null>(null);
  const [sending, setSending] = useState(false);
  const [small, setSmall] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const token = await getAccessToken();
      if (!token) return;
      const res = await fetch('/api/kyc/address-recheck', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (res.ok && json?.success) setRecheck(json.data ?? null);
    } catch {
      // Nothing is shown if the state cannot be read.
    }
  }, [getAccessToken]);

  useEffect(() => {
    if (!ready || !authenticated) {
      setRecheck(null);
      return;
    }
    void load();
    const reload = setInterval(() => void load(), 5 * 60_000);
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      clearInterval(reload);
      clearInterval(tick);
    };
  }, [ready, authenticated, load]);

  const send = async (file: File) => {
    if (file.size > MAX_FILE_BYTES) {
      toast.error('The bill must be 5 MB or smaller.');
      return;
    }
    setSending(true);
    try {
      const token = await getAccessToken();
      const body = new FormData();
      body.append('file', file);
      const res = await fetch('/api/kyc/address-recheck', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body,
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        toast.error(json?.error || "We couldn't check your bill. Please try again.");
      } else if (json.data.outcome === 'cleared') {
        toast.success('Thank you. Your proof of address is accepted.');
      } else if (json.data.outcome === 'awaiting_staff') {
        toast.success('Your bill was received and will be reviewed by our team.');
      } else {
        toast.error('This bill still does not fit your account. See the points listed.');
      }
      await load();
    } catch {
      toast.error("We couldn't check your bill. Please try again.");
    } finally {
      setSending(false);
      if (input.current) input.current.value = '';
    }
  };

  if (!recheck) return null;
  const held = recheck.state === 'blocked' || new Date(recheck.deadline).getTime() <= now;
  const waiting = recheck.state === 'submitted';
  const title = held
    ? 'Your account is on hold'
    : waiting
      ? 'Your proof of address is being reviewed'
      : 'Action needed: proof of address';

  if (small) {
    return (
      <button
        type="button"
        onClick={() => setSmall(false)}
        className={`fixed bottom-4 right-4 z-50 rounded-full px-4 py-2 text-sm font-medium text-white shadow-lg ${held ? 'bg-red-600' : 'bg-amber-600'}`}
      >
        {title}
      </button>
    );
  }

  return (
    <div
      role="alert"
      className={`fixed bottom-4 left-4 right-4 z-50 mx-auto max-w-md rounded-2xl border p-4 text-sm shadow-xl sm:left-auto ${
        held
          ? 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100'
          : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="font-semibold">{title}</p>
        <button type="button" onClick={() => setSmall(true)} aria-label="Make smaller">
          –
        </button>
      </div>
      <p className="mt-2">
        {held
          ? 'You cannot send money until we receive a valid utility bill for your address.'
          : waiting
            ? 'You do not need to do anything now. We will contact you if we need more.'
            : `Your address was accepted, but the utility bill you sent needs replacing. Upload the right bill within ${timeLeft(recheck.deadline, now)}, or sending money will be put on hold.`}
      </p>
      {recheck.flags.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5">
          {recheck.flags.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      {!waiting && recheck.uploadsLeft > 0 && (
        <div className="mt-3">
          <p className="mb-2 text-xs opacity-80">
            A bill in your own name, for the address you entered, issued in the last three months.
            PDF or photo, up to 5 MB.
          </p>
          <input
            ref={input}
            type="file"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            disabled={sending}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void send(f);
            }}
            className="block w-full text-xs"
          />
          {sending && <p className="mt-2 text-xs">Checking your bill…</p>}
        </div>
      )}
      {!waiting && recheck.uploadsLeft === 0 && (
        <p className="mt-3 text-xs">Please contact support to settle this.</p>
      )}
    </div>
  );
}
