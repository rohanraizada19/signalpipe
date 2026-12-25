import { describe, expect, it } from 'vitest';
import { generateApiKey, getApiKeyPrefix, hashApiKey, hashesMatch } from './api-key.js';

describe('api-key helpers', () => {
  it('generates unique high-entropy keys with the default prefix', () => {
    const first = generateApiKey();
    const second = generateApiKey();

    expect(first.startsWith('sp_live_')).toBe(true);
    expect(second.startsWith('sp_live_')).toBe(true);
    expect(first).not.toBe(second);
    expect(first.length).toBeGreaterThanOrEqual(40);
  });

  it('produces deterministic SHA-256 hex hashes', () => {
    const hashA = hashApiKey('sp_live_test_key');
    const hashB = hashApiKey('sp_live_test_key');
    const hashC = hashApiKey('sp_live_other_key');

    expect(hashA).toHaveLength(64);
    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashC);
  });

  it('extracts a short display prefix without revealing the full secret', () => {
    const key = 'sp_live_abcdefghijklmnopqrstuvwxyz';
    const prefix = getApiKeyPrefix(key);

    expect(prefix).toBe('sp_live_abcdef');
    expect(prefix.length).toBeLessThan(key.length);
  });

  it('compares hashes safely for matches, mismatches, and length differences', () => {
    const expected = hashApiKey('sp_live_secret');
    const actual = hashApiKey('sp_live_secret');
    const wrong = hashApiKey('sp_live_wrong');

    expect(hashesMatch(expected, actual)).toBe(true);
    expect(hashesMatch(expected, wrong)).toBe(false);
    expect(hashesMatch(expected, 'abcd')).toBe(false);
    expect(hashesMatch('', '')).toBe(false);
    expect(hashesMatch('not-hex', 'also-bad')).toBe(false);
  });
});
