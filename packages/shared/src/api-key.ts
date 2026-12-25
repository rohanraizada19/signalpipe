import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const API_KEY_PREFIX = 'sp_live_';
const API_KEY_RANDOM_BYTES = 24;
const DISPLAY_PREFIX_LENGTH = 14;
const VALID_HEX_REGEX = /^[0-9a-f]+$/i;

/**
 * Generates a high-entropy API key (192 bits of randomness) with a human-readable prefix.
 * Only show the raw key to the caller once; persist only its SHA-256 hash.
 */
export function generateApiKey(prefix = API_KEY_PREFIX): string {
  const token = randomBytes(API_KEY_RANDOM_BYTES).toString('base64url');
  return `${prefix}${token}`;
}

/**
 * Hashes a raw API key with SHA-256 for safe database storage.
 * Note: Fast cryptographic hashing is safe here because API keys are high-entropy random tokens
 * (unlike human passwords, which require slow hashes like Argon2/bcrypt).
 */
export function hashApiKey(rawKey: string): string {
  return createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

/**
 * Returns a short non-sensitive prefix for logs and dashboard display.
 */
export function getApiKeyPrefix(rawKey: string): string {
  return rawKey.slice(0, DISPLAY_PREFIX_LENGTH);
}

/**
 * Compares two hex-encoded hashes in constant time to prevent timing side-channel attacks.
 */
export function hashesMatch(expectedHex: string, actualHex: string): boolean {
  if (
    expectedHex.length === 0 ||
    expectedHex.length % 2 !== 0 ||
    expectedHex.length !== actualHex.length ||
    !VALID_HEX_REGEX.test(expectedHex) ||
    !VALID_HEX_REGEX.test(actualHex)
  ) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(actualHex, 'hex');
  return timingSafeEqual(expectedBuf, actualBuf);
}
