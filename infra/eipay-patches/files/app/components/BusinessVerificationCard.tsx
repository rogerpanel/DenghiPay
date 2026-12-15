'use client';
/**
 * "Verify your business" (tier 4), shown in the profile to tier 3 accounts.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 */
import { useCallback, useEffect, useState } from 'react';
import { usePrivy } from '@privy-io/react-auth';
import { toast } from 'sonner';
import { inputClasses, primaryBtnClasses, secondaryBtnClasses } from './Styles';
import { KYC_TIERS } from '../context/KYCContext';
import { formatUsdAmount } from '../utils';

const COUNTRIES: { code: string; name: string }[] = [
  { code: 'NG', name: 'Nigeria' },
  { code: 'KE', name: 'Kenya' },
  { code: 'TZ', name: 'Tanzania' },
  { code: 'UG', name: 'Uganda' },
  { code: 'CD', name: 'DR Congo' },
  { code: 'GH', name: 'Ghana' },
  { code: 'RW', name: 'Rwanda' },
  { code: 'ZA', name: 'South Africa' },
];

const MAX_FILE_BYTES = 5 * 1024 * 1024;

interface Application {
  status: 'pending' | 'approved' | 'rejected';
  legalName: string;
  reviewNote: string | null;
}

export default function BusinessVerificationCard() {
  const { getAccessToken } = usePrivy();
  const [application, setApplication] = useState<Application | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [legalName, setLegalName] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [country, setCountry] = useState('');
  const [directorName, setDirectorName] = useState('');
  const [file, setFile] = useState<File | null>(null);

  const load = useCallback(async () => {
    try {
      const token = await getAccessToken();
      if (!token) return;
      const res = await fetch('/api/kyc/business', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (res.ok && json?.success) setApplication(json.data ?? null);
    } catch {
      // The card still offers the form; a failed read is not shown as an error.
    } finally {
      setLoaded(true);
    }
  }, [getAccessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const cap = KYC_TIERS[4]?.limits.monthly ?? 0;
  const ready =
    legalName.trim().length >= 2 &&
    registrationNumber.trim().length >= 3 &&
    country !== '' &&
    directorName.trim().length >= 2 &&
    file !== null;

  const submit = async () => {
    if (!ready || !file || submitting) return;
    if (file.size > MAX_FILE_BYTES) {
      toast.error('The certificate must be 5 MB or smaller.');
      return;
    }
    setSubmitting(true);
    try {
      const token = await getAccessToken();
      if (!token) {
        toast.error('Session expired. Please sign in again.');
        return;
      }
      const form = new FormData();
      form.append('legalName', legalName);
      form.append('registrationNumber', registrationNumber);
      form.append('country', country);
      form.append('directorName', directorName);
      form.append('file', file);
      const res = await fetch('/api/kyc/business', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error('Business verification not sent', {
          description: json?.error || 'Please try again.',
        });
        return;
      }
      toast.success('Business verification sent', {
        description: 'Our compliance team will review it.',
      });
      setOpen(false);
      await load();
    } catch {
      toast.error('Business verification not sent', { description: 'Please try again.' });
    } finally {
      setSubmitting(false);
    }
  };

  if (!loaded) return null;

  if (application?.status === 'pending') {
    return (
      <div className="rounded-[20px] border border-border-light p-4 text-sm font-light text-text-secondary dark:border-white/5 dark:text-white/60">
        <p className="font-medium text-text-body dark:text-white">
          Business verification under review
        </p>
        <p className="mt-1">
          We received the documents for {application.legalName}. Our compliance team will review
          them; your limit changes once they approve.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-[20px] border border-border-light p-4 dark:border-white/5">
      <div className="text-sm font-light text-text-secondary dark:text-white/60">
        <p className="font-medium text-text-body dark:text-white">Sending for a company?</p>
        <p className="mt-1">
          Verify your registered business to raise your limit
          {cap > 0 ? ` to $${formatUsdAmount(cap)} a month` : ''}.
        </p>
        {application?.status === 'rejected' && (
          <p className="mt-2 text-red-600 dark:text-red-400">
            Your last application was not approved
            {application.reviewNote ? `: ${application.reviewNote}` : '.'} You can apply again.
          </p>
        )}
      </div>

      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={`${secondaryBtnClasses} w-full`}
        >
          Verify your business
        </button>
      ) : (
        <div className="space-y-3">
          <input
            className={inputClasses}
            placeholder="Registered company name"
            aria-label="Registered company name"
            maxLength={200}
            value={legalName}
            onChange={(e) => setLegalName(e.target.value)}
          />
          <input
            className={inputClasses}
            placeholder="Registration number"
            aria-label="Registration number"
            maxLength={60}
            value={registrationNumber}
            onChange={(e) => setRegistrationNumber(e.target.value)}
          />
          <select
            className={inputClasses}
            aria-label="Country of registration"
            value={country}
            onChange={(e) => setCountry(e.target.value)}
          >
            <option value="">Country of registration</option>
            {COUNTRIES.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
          <input
            className={inputClasses}
            placeholder="Full name of a director"
            aria-label="Full name of a director"
            maxLength={200}
            value={directorName}
            onChange={(e) => setDirectorName(e.target.value)}
          />
          <label className="block text-sm font-light text-text-secondary dark:text-white/60">
            Registration certificate (PDF, JPEG, PNG or WebP, up to 5 MB)
            <input
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              className="mt-1 block w-full text-sm"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={submitting}
              className={`${secondaryBtnClasses} w-full`}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={!ready || submitting}
              className={`${primaryBtnClasses} w-full`}
            >
              {submitting ? 'Sending…' : 'Send for review'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
