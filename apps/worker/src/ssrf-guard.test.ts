import { describe, expect, it } from 'vitest';
import { assertSafeWebhookUrl, isRestrictedIpAddress } from './ssrf-guard.js';

describe('ssrf-guard', () => {
  it('flags private, loopback, metadata, and IPv4-mapped IPv6 addresses as restricted', () => {
    expect(isRestrictedIpAddress('127.0.0.1')).toBe(true);
    expect(isRestrictedIpAddress('10.0.0.5')).toBe(true);
    expect(isRestrictedIpAddress('172.16.0.1')).toBe(true);
    expect(isRestrictedIpAddress('192.168.1.10')).toBe(true);
    expect(isRestrictedIpAddress('169.254.169.254')).toBe(true);
    expect(isRestrictedIpAddress('::1')).toBe(true);
    expect(isRestrictedIpAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isRestrictedIpAddress('fe80::1')).toBe(true);
  });

  it('allows public IPv4 and IPv6 addresses', () => {
    expect(isRestrictedIpAddress('93.184.216.34')).toBe(false);
    expect(isRestrictedIpAddress('8.8.8.8')).toBe(false);
    expect(isRestrictedIpAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });

  it('blocks localhost and private DNS resolutions when allowLocalWebhooks is false', async () => {
    await expect(assertSafeWebhookUrl('http://localhost:5001/hook', false)).rejects.toThrow(
      /local/,
    );
    await expect(
      assertSafeWebhookUrl('http://169.254.169.254/latest/meta-data', false),
    ).rejects.toThrow(/restricted/);
    await expect(
      assertSafeWebhookUrl('https://evil.example.com/hook', false, {
        resolveAll: async () => ['127.0.0.1'],
      }),
    ).rejects.toThrow(/restricted/);
  });

  it('allows public URLs and permits localhost only when allowLocalWebhooks is true', async () => {
    await expect(
      assertSafeWebhookUrl('https://hooks.example.com/webhook', false, {
        resolveAll: async () => ['93.184.216.34'],
      }),
    ).resolves.toBeUndefined();

    await expect(assertSafeWebhookUrl('http://localhost:5001/hook', true)).resolves.toBeUndefined();
  });
});
