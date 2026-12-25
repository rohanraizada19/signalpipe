import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  WEBHOOK_SECRET_ENCRYPTION_KEY: 'a'.repeat(64),
};

describe('loadConfig', () => {
  it('loads valid defaults for development', () => {
    const config = loadConfig({
      ...BASE_ENV,
      NODE_ENV: 'development',
      ALLOW_LOCAL_WEBHOOKS: 'true',
    });

    expect(config.API_PORT).toBe(4000);
    expect(config.ALLOW_LOCAL_WEBHOOKS).toBe(true);
    expect(config.MAX_DELIVERY_ATTEMPTS).toBe(8);
  });

  it('rejects malformed encryption keys', () => {
    expect(() =>
      loadConfig({ ...BASE_ENV, WEBHOOK_SECRET_ENCRYPTION_KEY: 'not-a-valid-key' }),
    ).toThrow(/Invalid environment configuration/);
  });

  it('refuses the example encryption key in production', () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        NODE_ENV: 'production',
        WEBHOOK_SECRET_ENCRYPTION_KEY:
          '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      }),
    ).toThrow(/example encryption key/);
  });

  it('refuses ALLOW_LOCAL_WEBHOOKS=true in production', () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        NODE_ENV: 'production',
        ALLOW_LOCAL_WEBHOOKS: 'true',
      }),
    ).toThrow(/SSRF/);
  });
});
