/**
 * @jest-environment node
 */
const parse = jest.fn();
jest.mock('@anthropic-ai/sdk', () => {
  class APIError extends Error {
    status?: number;
  }
  class AuthenticationError extends APIError {}
  class RateLimitError extends APIError {}
  class BadRequestError extends APIError {}
  class APIConnectionError extends APIError {}
  class Anthropic {
    static APIError = APIError;
    static AuthenticationError = AuthenticationError;
    static RateLimitError = RateLimitError;
    static BadRequestError = BadRequestError;
    static APIConnectionError = APIConnectionError;
    beta = { messages: { parse } };
  }
  return { __esModule: true, default: Anthropic };
});
jest.mock('@anthropic-ai/sdk/helpers/beta/zod', () => ({
  betaZodOutputFormat: () => ({ type: 'json_schema' }),
}));

import Anthropic from '@anthropic-ai/sdk';
import {
  checkBusinessCertificate,
  compareCertificate,
  sameCompanyName,
  samePersonName,
  sameRegistrationNumber,
  type CertificateReading,
} from '@/app/lib/document-check';

const form = {
  legalName: 'COGEL SARL',
  registrationNumber: 'CD/KNG/RCCM/22-B-01790',
  country: 'CD',
  directorName: 'Roger Nick Anaedevha',
};
const reading: CertificateReading = {
  is_registration_certificate: true,
  legible: true,
  company_name: 'Cogel S.A.R.L.',
  registration_number: 'CD/KNG/RCCM/22-B-01790',
  country: 'cd',
  registration_date: '2022-05-01',
  people_named: ['ANAEDEVHA Roger Nick'],
  signs_of_alteration: null,
};
const pdf = { bytes: Buffer.from('%PDF-1.4'), contentType: 'application/pdf' };

describe('comparing names and numbers', () => {
  it('ignores legal form, case, accents and punctuation in company names', () => {
    expect(sameCompanyName('COGEL SARL', 'Cogel')).toBe(true);
    expect(sameCompanyName('Société Générale Ltd', 'SOCIETE GENERALE LIMITED')).toBe(true);
    expect(sameCompanyName('COGEL SARL', 'COGEB SARL')).toBe(false);
    expect(sameCompanyName('SARL', 'Ltd')).toBe(false);
  });
  it('compares registration numbers on letters and digits only', () => {
    expect(sameRegistrationNumber('CD/KNG/RCCM/22-B-01790', 'cd kng rccm 22 b 01790')).toBe(true);
    expect(sameRegistrationNumber('CD/KNG/RCCM/22-B-01790', 'CD/KNG/RCCM/22-B-01791')).toBe(false);
    expect(sameRegistrationNumber('', '')).toBe(false);
  });
  it('matches a person whatever the word order, but not on one shared name', () => {
    expect(samePersonName('Roger Nick Anaedevha', 'ANAEDEVHA, Roger Nick')).toBe(true);
    expect(samePersonName('Roger Anaedevha', 'Roger Nick Anaedevha')).toBe(true);
    expect(samePersonName('Roger Anaedevha', 'Roger Smith')).toBe(false);
    expect(samePersonName('Roger', 'Roger Nick Anaedevha')).toBe(false);
  });
});

describe('compareCertificate', () => {
  it('raises nothing when the document agrees with the form', () => {
    const r = compareCertificate(reading, form);
    expect(r.flags).toEqual([]);
    expect(r.matches).toHaveLength(4);
  });
  it('flags each difference in plain words', () => {
    const r = compareCertificate(
      {
        ...reading,
        company_name: 'Other Trading Ltd',
        registration_number: 'RC 123456',
        country: 'NG',
        people_named: ['Jane Doe'],
        signs_of_alteration: 'the number is in a different font',
      },
      form,
    );
    expect(r.matches).toEqual([]);
    expect(r.flags.join(' ')).toMatch(/Company name differs.*Other Trading Ltd/);
    expect(r.flags.join(' ')).toMatch(/Registration number differs/);
    expect(r.flags.join(' ')).toMatch(/Country differs.*NG/);
    expect(r.flags.join(' ')).toMatch(/director named on the form does not appear/);
    expect(r.flags.join(' ')).toMatch(/Possible alteration/);
  });
  it('flags a document of the wrong kind or one that cannot be read', () => {
    const r = compareCertificate(
      {
        ...reading,
        is_registration_certificate: false,
        legible: false,
        company_name: null,
        registration_number: null,
        people_named: [],
      },
      form,
    );
    expect(r.flags.length).toBeGreaterThanOrEqual(5);
  });
});

describe('checkBusinessCertificate', () => {
  beforeEach(() => {
    parse.mockReset();
    process.env.ANTHROPIC_API_KEY = 'test-key';
    delete process.env.DOCUMENT_CHECK_MODEL;
  });

  it('does nothing, and calls nobody, when no key is set', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const r = await checkBusinessCertificate(pdf, form);
    expect(r.status).toBe('not_configured');
    expect(parse).not.toHaveBeenCalled();
  });

  it('sends a PDF as a document and returns the comparison', async () => {
    parse.mockResolvedValue({
      stop_reason: 'end_turn',
      model: 'claude-opus-5-5',
      parsed_output: reading,
    });
    const r = await checkBusinessCertificate(pdf, form);
    expect(r.status).toBe('read');
    expect(r.flags).toEqual([]);
    const sent = parse.mock.calls[0][0];
    expect(sent.model).toBe('claude-opus-5-5');
    expect(sent.fallbacks).toBe('default');
    expect(sent.messages[0].content[0].type).toBe('document');
    // The form's values are compared in our code, never given to the model.
    expect(JSON.stringify(sent)).not.toContain('01790');
  });

  it('sends a photo as an image and honours the model setting', async () => {
    process.env.DOCUMENT_CHECK_MODEL = 'claude-sonnet-5-5';
    parse.mockResolvedValue({
      stop_reason: 'end_turn',
      model: 'claude-sonnet-5-5',
      parsed_output: reading,
    });
    await checkBusinessCertificate({ bytes: Buffer.from('x'), contentType: 'image/jpeg' }, form);
    const sent = parse.mock.calls[0][0];
    expect(sent.model).toBe('claude-sonnet-5-5');
    expect(sent.messages[0].content[0].type).toBe('image');
  });

  it('reports a refusal and an empty answer without throwing', async () => {
    parse.mockResolvedValue({ stop_reason: 'refusal', model: 'm', parsed_output: null });
    expect((await checkBusinessCertificate(pdf, form)).status).toBe('declined');
    parse.mockResolvedValue({ stop_reason: 'end_turn', model: 'm', parsed_output: null });
    expect((await checkBusinessCertificate(pdf, form)).status).toBe('unreadable');
  });

  it('turns an API failure into advice to read by hand, logging no document data', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    parse.mockRejectedValue(
      new Anthropic.RateLimitError(
        'slow down' as never,
        undefined as never,
        undefined as never,
        undefined as never,
      ),
    );
    const r = await checkBusinessCertificate(pdf, form);
    expect(r.status).toBe('failed');
    expect(r.flags[0]).toMatch(/rate_limited/);
    expect(JSON.stringify(log.mock.calls)).not.toContain('COGEL');
    log.mockRestore();
  });
});
