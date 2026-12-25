import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, generateWebhookSecret } from './encryption.js';

const TEST_KEY = 'a'.repeat(64);
const WRONG_KEY = 'b'.repeat(64);

describe('secret encryption helpers', () => {
  it('generates unique high-entropy webhook secrets with whsec_ prefix', () => {
    const first = generateWebhookSecret();
    const second = generateWebhookSecret();

    expect(first.startsWith('whsec_')).toBe(true);
    expect(second.startsWith('whsec_')).toBe(true);
    expect(first).not.toBe(second);
    expect(first.length).toBeGreaterThanOrEqual(45);
  });

  it('round-trips encryption and decryption with versioned AES-256-GCM format', () => {
    const secret = generateWebhookSecret();
    const encrypted = encryptSecret(secret, TEST_KEY);

    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(encrypted).not.toContain(secret);
    expect(decryptSecret(encrypted, TEST_KEY)).toBe(secret);
  });

  it('produces unique ciphertexts for the same plaintext due to random IVs', () => {
    const secret = 'whsec_same_secret_value';
    const first = encryptSecret(secret, TEST_KEY);
    const second = encryptSecret(secret, TEST_KEY);

    expect(first).not.toBe(second);
    expect(decryptSecret(first, TEST_KEY)).toBe(secret);
    expect(decryptSecret(second, TEST_KEY)).toBe(secret);
  });

  it('rejects wrong keys, tampered ciphertexts, and malformed payloads', () => {
    const encrypted = encryptSecret('whsec_sensitive', TEST_KEY);
    const parts = encrypted.split(':');
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:deadbeef`;

    expect(() => decryptSecret(encrypted, WRONG_KEY)).toThrow();
    expect(() => decryptSecret(tampered, TEST_KEY)).toThrow();
    expect(() => decryptSecret('invalid', TEST_KEY)).toThrow();
    expect(() => encryptSecret('whsec_x', 'too-short')).toThrow();
  });
});
