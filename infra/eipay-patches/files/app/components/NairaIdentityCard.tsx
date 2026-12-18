'use client';
/**
 * "Verify with your BVN or NIN", shown in the profile once the phone is
 * verified and until a BVN or NIN is on record. Naira can only be sent by
 * someone verified with one of the two.
 * Added by DenghiPay's infra/eipay-patches; not part of the developers' code.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePrivy } from '@privy-io/react-auth';
import { toast } from 'sonner';
import { inputClasses, primaryBtnClasses, secondaryBtnClasses } from './Styles';
import { useKYC } from '../context/KYCContext';

type IdType = 'BVN' | 'NIN';

export default function NairaIdentityCard() {
  const { getAccessToken } = usePrivy();
  const { refreshStatus } = useKYC();
  const [offer, setOffer] = useState(false);
  const [upgrade, setUpgrade] = useState(false);
  const [open, setOpen] = useState(false);
  const [idType, setIdType] = useState<IdType>('BVN');
  const [idNumber, setIdNumber] = useState('');
  const [consent, setConsent] = useState(false);
  const [selfie, setSelfie] = useState<string | null>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraFailed, setCameraFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);

  const load = useCallback(async () => {
    try {
      const token = await getAccessToken();
      if (!token) return;
      const res = await fetch('/api/kyc/dojah-id', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (res.ok && json?.success) {
        setOffer(json.data.offer === true);
        setUpgrade(Number(json.data.tier) < 2);
      }
    } catch {
      // The card is simply not offered if this cannot be read.
    }
  }, [getAccessToken]);

  const stopCamera = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setCameraOn(false);
  }, []);

  useEffect(() => {
    void load();
    return stopCamera;
  }, [load, stopCamera]);

  // The preview is attached once the video element is really on the page, then
  // brought into view: the profile panel is narrow and it can open off-screen.
  useEffect(() => {
    const v = video.current;
    if (!cameraOn || !v || !stream.current) return;
    v.srcObject = stream.current;
    void v.play().catch(() => undefined);
    v.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [cameraOn]);

  const startCamera = async () => {
    setSelfie(null);
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 720 } },
        audio: false,
      });
      stream.current = s;
      setCameraOn(true);
    } catch {
      setCameraFailed(true);
    }
  };

  const takePicture = () => {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const side = Math.min(v.videoWidth, v.videoHeight, 720);
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    canvas
      .getContext('2d')
      ?.drawImage(
        v,
        (v.videoWidth - side) / 2,
        (v.videoHeight - side) / 2,
        side,
        side,
        0,
        0,
        side,
        side,
      );
    setSelfie(canvas.toDataURL('image/jpeg', 0.9));
    stopCamera();
  };

  // Where the browser gives no camera to the page, the phone's own camera app.
  const pickPicture = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setSelfie(typeof reader.result === 'string' ? reader.result : null);
    reader.readAsDataURL(file);
  };

  const ready = /^\d{11}$/.test(idNumber) && consent && selfie !== null;

  const submit = async () => {
    if (!ready || submitting) return;
    setSubmitting(true);
    try {
      const token = await getAccessToken();
      if (!token) {
        toast.error('Session expired. Please sign in again.');
        return;
      }
      const res = await fetch('/api/kyc/dojah-id', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ idType, idNumber, selfie, consent: true }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error('Not verified', { description: json?.error || 'Please try again.' });
        setSelfie(null);
        return;
      }
      toast.success(`Your ${idType} is verified`, {
        description: 'You can now send naira.',
      });
      setOpen(false);
      setOffer(false);
      await refreshStatus(true);
    } catch {
      toast.error('Not verified', { description: 'Please try again.' });
    } finally {
      setSubmitting(false);
    }
  };

  if (!offer) return null;

  return (
    <div className="space-y-3 rounded-[20px] border border-border-light p-4 dark:border-white/5">
      <div className="text-sm font-light text-text-secondary dark:text-white/60">
        <p className="font-medium text-text-body dark:text-white">Sending naira?</p>
        <p className="mt-1">
          Naira can only be sent by someone verified with a Nigerian BVN or NIN.{' '}
          {upgrade
            ? 'Verify with yours and a selfie to unlock sending.'
            : 'Add yours with a selfie; your limit stays the same.'}
        </p>
      </div>

      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={`${secondaryBtnClasses} w-full`}
        >
          Verify with BVN or NIN
        </button>
      ) : (
        <div className="space-y-3">
          <select
            className={inputClasses}
            aria-label="Type of number"
            value={idType}
            onChange={(e) => setIdType(e.target.value as IdType)}
          >
            <option value="BVN">BVN (Bank Verification Number)</option>
            <option value="NIN">NIN (National Identification Number)</option>
          </select>
          <input
            className={inputClasses}
            inputMode="numeric"
            autoComplete="off"
            placeholder={`Your 11-digit ${idType}`}
            aria-label={`Your 11-digit ${idType}`}
            maxLength={11}
            value={idNumber}
            onChange={(e) => setIdNumber(e.target.value.replace(/\D/g, ''))}
          />

          <div className="text-sm font-light text-text-secondary dark:text-white/60">
            <p>Selfie: face the camera in good light, without a hat or glasses.</p>
            {cameraOn && (
              <div className="mt-2 space-y-2">
                <video
                  ref={video}
                  autoPlay
                  playsInline
                  muted
                  className="mx-auto aspect-square w-full max-w-[16rem] -scale-x-100 rounded-2xl border-2 border-lavender-500 bg-black object-cover"
                />
                <p className="text-center text-xs">
                  You should see yourself above. Centre your face, then press the button.
                </p>
                <button
                  type="button"
                  onClick={takePicture}
                  className={`${secondaryBtnClasses} w-full`}
                >
                  Take picture
                </button>
              </div>
            )}
            {selfie && !cameraOn && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={selfie}
                alt="Your selfie"
                className="mx-auto mt-2 aspect-square w-32 rounded-2xl object-cover"
              />
            )}
            {!cameraOn && !cameraFailed && (
              <button
                type="button"
                onClick={startCamera}
                className={`${secondaryBtnClasses} mt-2 w-full`}
              >
                {selfie ? 'Retake selfie' : 'Open camera'}
              </button>
            )}
            {cameraFailed && (
              <label className="mt-2 block">
                The camera could not be opened here. Take a selfie with your phone instead:
                <input
                  type="file"
                  accept="image/jpeg,image/png"
                  capture="user"
                  className="mt-1 block w-full text-sm"
                  onChange={(e) => pickPicture(e.target.files?.[0])}
                />
              </label>
            )}
          </div>

          <label className="flex items-start gap-2 text-sm font-light text-text-secondary dark:text-white/60">
            <input
              type="checkbox"
              className="mt-1"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>
              I agree that my {idType} and selfie are checked against the Nigerian register by our
              verification partner, and kept as the record of this check.
            </span>
          </label>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                stopCamera();
                setOpen(false);
              }}
              className={`${secondaryBtnClasses} flex-1`}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={submit}
              className={`${primaryBtnClasses} flex-1`}
              disabled={!ready || submitting}
            >
              {submitting ? 'Checking…' : 'Verify'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
