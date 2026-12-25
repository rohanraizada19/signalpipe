import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const DUMMY_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

// Load monorepo root .env in local dev only; real container/prod env vars always take precedence.
const currentDir = path.dirname(fileURLToPath(import.meta.url));
if (!process.env.DATABASE_URL) {
  dotenv.config({ path: path.resolve(currentDir, '../../../.env') });
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    WEBHOOK_SECRET_ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-f]{64}$/i, 'Must be 64 hex characters (32 bytes)'),
    ALLOW_LOCAL_WEBHOOKS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    CORS_ORIGIN: z.string().default('*'),
    MAX_DELIVERY_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(8),
    SECRET_ROTATION_GRACE_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production') {
      if (env.WEBHOOK_SECRET_ENCRYPTION_KEY.toLowerCase() === DUMMY_ENCRYPTION_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['WEBHOOK_SECRET_ENCRYPTION_KEY'],
          message: 'Refusing to start in production with the example encryption key',
        });
      }
      if (env.ALLOW_LOCAL_WEBHOOKS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ALLOW_LOCAL_WEBHOOKS'],
          message: 'ALLOW_LOCAL_WEBHOOKS must be false in production to prevent SSRF',
        });
      }
    }
  });

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${formatted}`);
  }
  return parsed.data;
}
