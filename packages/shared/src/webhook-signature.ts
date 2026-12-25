import { createHmac } from 'node:crypto';
import { hashesMatch } from './api-key.js';

export const WEBHOOK_HEADERS = {
  id: 'Webhook-Id',
  timestamp: 'Webhook-Timestamp',
  signature: 'Webhook-Signature',
} as const;

const SIGNATURE_VERSION = 'v1';
const DEFAULT_MAX_AGE_SECONDS = 300; // 5 minutes replay window

/**
 * Computes an HMAC-SHA256 hex signature over `${timestamp}.${rawBody}`.
 * Including the timestamp binds the signature to a specific moment, blocking replay attacks.
 */
export function computeWebhookSignature(
  timestamp: number | string,
  rawBody: string,
  secret: string,
): string {
  const signedContent = `${timestamp}.${rawBody}`;
  return createHmac('sha256', secret).update(signedContent, 'utf8').digest('hex');
}

/**
 * Builds the `Webhook-Signature` header value.
 * Supports multiple secrets (e.g., current + previous during a rotation grace period):
 * format is `v1=<hex1>,v1=<hex2>`.
 */
export function buildWebhookSignatureHeader(
  timestamp: number | string,
  rawBody: string,
  secrets: string[],
): string {
  if (secrets.length === 0) {
    throw new Error('At least one signing secret is required');
  }
  return secrets
    .map((secret) => `${SIGNATURE_VERSION}=${computeWebhookSignature(timestamp, rawBody, secret)}`)
    .join(',');
}

export interface VerifyWebhookSignatureInput {
  timestampHeader: string | undefined;
  signatureHeader: string | undefined;
  rawBody: string;
  secret: string;
  maxAgeSeconds?: number;
  nowSeconds?: number;
}

export type VerifyWebhookSignatureResult =
  | { valid: true }
  | {
      valid: false;
      reason:
        'missing_header' | 'invalid_timestamp' | 'timestamp_out_of_range' | 'invalid_signature';
    };

/**
 * Verifies an incoming webhook request using constant-time comparison and a replay window.
 * Accepts comma-separated `v1=<hex>` signatures so receivers seamlessly handle key rotation.
 */
export function verifyWebhookSignature(
  input: VerifyWebhookSignatureInput,
): VerifyWebhookSignatureResult {
  const { timestampHeader, signatureHeader, rawBody, secret } = input;
  if (!timestampHeader || !signatureHeader) {
    return { valid: false, reason: 'missing_header' };
  }

  if (!/^\d+$/.test(timestampHeader.trim())) {
    return { valid: false, reason: 'invalid_timestamp' };
  }

  const timestamp = Number.parseInt(timestampHeader.trim(), 10);
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxAgeSeconds = input.maxAgeSeconds ?? DEFAULT_MAX_AGE_SECONDS;

  if (Math.abs(nowSeconds - timestamp) > maxAgeSeconds) {
    return { valid: false, reason: 'timestamp_out_of_range' };
  }

  const expected = computeWebhookSignature(timestamp, rawBody, secret);
  const candidates = signatureHeader
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${SIGNATURE_VERSION}=`))
    .map((part) => part.slice(SIGNATURE_VERSION.length + 1));

  if (candidates.some((candidate) => hashesMatch(expected, candidate))) {
    return { valid: true };
  }

  return { valid: false, reason: 'invalid_signature' };
}
