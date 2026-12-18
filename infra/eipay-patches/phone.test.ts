/**
 * Tests for the phone-code routing change in apply.mjs. Run inside a patched
 * eipay checkout by infra/eipay-patches/test.sh.
 */
import { validatePhoneNumber } from '@/app/lib/phone-validation';

const KUDI = ['KUDISMS_API_KEY', 'KUDISMS_APP_NAME_CODE', 'KUDISMS_TEMPLATE_CODE'];
const NIGERIAN = '+2348031234567';

describe('which service sends the phone code', () => {
  const saved = { ...process.env };
  beforeEach(() => KUDI.forEach((k) => delete process.env[k]));
  afterAll(() => {
    process.env = saved;
  });

  it('sends a Nigerian number through Twilio while KudiSMS is not set up', () => {
    const v = validatePhoneNumber(NIGERIAN);
    expect(v.isValid).toBe(true);
    expect(v.country).toBe('NG');
    expect(v.provider).toBe('twilio');
    expect(v.isNigerian).toBe(false);
    expect(v.e164Format).toBe(NIGERIAN);
  });

  it('still uses Twilio when only the KudiSMS key is present', () => {
    process.env.KUDISMS_API_KEY = 'k';
    process.env.KUDISMS_APP_NAME_CODE = '  ';
    expect(validatePhoneNumber(NIGERIAN).provider).toBe('twilio');
  });

  it('uses KudiSMS for a Nigerian number once all three values are present', () => {
    KUDI.forEach((k) => (process.env[k] = 'x'));
    const v = validatePhoneNumber(NIGERIAN);
    expect(v.provider).toBe('kudisms');
    expect(v.isNigerian).toBe(true);
  });

  it('keeps other countries on Twilio whatever KudiSMS has', () => {
    KUDI.forEach((k) => (process.env[k] = 'x'));
    expect(validatePhoneNumber('+254712345678').provider).toBe('twilio');
  });
});
