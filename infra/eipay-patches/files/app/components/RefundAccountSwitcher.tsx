'use client';
/**
 * The user's other saved bank accounts for a currency: switch to one, remove
 * one, or add another. Shown under the account in use on the review screen.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { RefundAccountDetails } from '../types';

type Saved = RefundAccountDetails & { id: string; isDefault: boolean };

interface Props {
  currency: string;
  /** The account in use; a change here means the list should be read again. */
  current: RefundAccountDetails | null;
  getAccessToken: () => Promise<string | null>;
  onChange: (account: RefundAccountDetails | null) => void;
  onAddAnother: () => void;
}

const MAX_ACCOUNTS = 5;

export default function RefundAccountSwitcher({
  currency,
  current,
  getAccessToken,
  onChange,
  onAddAnother,
}: Props) {
  const [accounts, setAccounts] = useState<Saved[]>([]);
  const [busy, setBusy] = useState(false);
  const currentKey = current ? `${current.institutionCode}:${current.accountNumber}` : '';

  const call = useCallback(
    async (method: 'GET' | 'POST' | 'DELETE', id?: string) => {
      const token = await getAccessToken();
      if (!token) return null;
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      const q = `currency=${encodeURIComponent(currency)}`;
      let res: Response;
      if (method === 'GET') {
        res = await fetch(`/api/v1/refund-account?${q}`, { headers });
      } else if (method === 'POST') {
        res = await fetch('/api/v1/refund-account/select', {
          method,
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ currency, id }),
        });
      } else {
        res = await fetch(`/api/v1/refund-account/select?${q}&id=${encodeURIComponent(id ?? '')}`, {
          method,
          headers,
        });
      }
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Please try again.');
      return json as { data: Saved | null; accounts?: Saved[] };
    },
    [currency, getAccessToken],
  );

  useEffect(() => {
    let cancelled = false;
    void call('GET')
      .then((json) => {
        if (!cancelled && json) setAccounts(json.accounts ?? []);
      })
      .catch(() => {
        // The account in use is still shown above; the list is an extra.
      });
    return () => {
      cancelled = true;
    };
  }, [call, currentKey]);

  const act = async (method: 'POST' | 'DELETE', id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const json = await call(method, id);
      if (json) {
        setAccounts(json.accounts ?? []);
        onChange(json.data);
      }
    } catch (e) {
      toast.error(method === 'POST' ? 'Account not switched' : 'Account not removed', {
        description: e instanceof Error ? e.message : 'Please try again.',
      });
    } finally {
      setBusy(false);
    }
  };

  const others = accounts.filter((a) => `${a.institutionCode}:${a.accountNumber}` !== currentKey);
  if (!current) return null;

  return (
    <div className="space-y-2 text-sm">
      {others.map((a) => (
        <div
          key={a.id}
          className="flex items-center justify-between gap-2 rounded-xl border border-border-light px-3 py-2 dark:border-white/10"
        >
          <span className="text-text-body dark:text-white/80">
            {a.institutionName} <span className="font-semibold">{a.accountNumber}</span>
          </span>
          <span className="flex shrink-0 gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => act('POST', a.id)}
              className="font-medium text-lavender-500 hover:underline disabled:opacity-50"
            >
              Use this
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => act('DELETE', a.id)}
              aria-label={`Remove ${a.institutionName} ${a.accountNumber}`}
              className="text-text-secondary hover:underline disabled:opacity-50 dark:text-white/50"
            >
              Remove
            </button>
          </span>
        </div>
      ))}
      {accounts.length < MAX_ACCOUNTS && (
        <button
          type="button"
          disabled={busy}
          onClick={onAddAnother}
          className="font-medium text-lavender-500 hover:underline disabled:opacity-50"
        >
          + Add another account
        </button>
      )}
    </div>
  );
}
