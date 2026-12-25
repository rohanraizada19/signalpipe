import { describe, expect, it } from 'vitest';
import {
  buildWebhookSignatureHeader,
  computeWebhookSignature,
  verifyWebhookSignature,
} from './webhook-signature.js';

const NOW = 1_766_660_000;
const SECRET = 'whsec_current_secret_value';
const OLD_SECRET = 'whsec_previous_secret_value';
const BODY = JSON.stringify({ id: 'evt_1', type: 'order.created', payload: { amount: 500 } });

describe('webhook signature helpers', () => {
  it('signs and verifies a valid webhook payload within the replay window', () => {
    const header = buildWebhookSignatureHeader(NOW, BODY, [SECRET]);
    const result = verifyWebhookSignature({
      timestampHeader: String(NOW),
      signatureHeader: header,
      rawBody: BODY,
      secret: SECRET,
      nowSeconds: NOW + 120,
    });

    expect(result).toEqual({ valid: true });
  });

  it('supports dual-signing during secret rotation grace periods', () => {
    const header = buildWebhookSignatureHeader(NOW, BODY, [SECRET, OLD_SECRET]);

    expect(
      verifyWebhookSignature({
        timestampHeader: String(NOW),
        signatureHeader: header,
        rawBody: BODY,
        secret: SECRET,
        nowSeconds: NOW,
      }),
    ).toEqual({ valid: true });

    expect(
      verifyWebhookSignature({
        timestampHeader: String(NOW),
        signatureHeader: header,
        rawBody: BODY,
        secret: OLD_SECRET,
        nowSeconds: NOW,
      }),
    ).toEqual({ valid: true });
  });

  it('rejects tampered payloads and wrong secrets', () => {
    const header = buildWebhookSignatureHeader(NOW, BODY, [SECRET]);

    expect(
      verifyWebhookSignature({
        timestampHeader: String(NOW),
        signatureHeader: header,
        rawBody: BODY.replace('500', '999'),
        secret: SECRET,
        nowSeconds: NOW,
      }),
    ).toEqual({ valid: false, reason: 'invalid_signature' });

    expect(
      verifyWebhookSignature({
        timestampHeader: String(NOW),
        signatureHeader: header,
        rawBody: BODY,
        secret: 'whsec_wrong_secret',
        nowSeconds: NOW,
      }),
    ).toEqual({ valid: false, reason: 'invalid_signature' });
  });

  it('rejects stale or far-future timestamps to prevent replay attacks', () => {
    const header = buildWebhookSignatureHeader(NOW, BODY, [SECRET]);

    expect(
      verifyWebhookSignature({
        timestampHeader: String(NOW),
        signatureHeader: header,
        rawBody: BODY,
        secret: SECRET,
        nowSeconds: NOW + 301,
      }),
    ).toEqual({ valid: false, reason: 'timestamp_out_of_range' });

    expect(
      verifyWebhookSignature({
        timestampHeader: String(NOW),
        signatureHeader: header,
        rawBody: BODY,
        secret: SECRET,
        nowSeconds: NOW - 301,
      }),
    ).toEqual({ valid: false, reason: 'timestamp_out_of_range' });
  });

  it('rejects missing or malformed headers deterministically', () => {
    expect(
      verifyWebhookSignature({
        timestampHeader: undefined,
        signatureHeader: `v1=${computeWebhookSignature(NOW, BODY, SECRET)}`,
        rawBody: BODY,
        secret: SECRET,
        nowSeconds: NOW,
      }),
    ).toEqual({ valid: false, reason: 'missing_header' });

    expect(
      verifyWebhookSignature({
        timestampHeader: 'not-a-number',
        signatureHeader: 'v1=abcd',
        rawBody: BODY,
        secret: SECRET,
        nowSeconds: NOW,
      }),
    ).toEqual({ valid: false, reason: 'invalid_timestamp' });
  });
});
