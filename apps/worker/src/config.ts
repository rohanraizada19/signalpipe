import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const DUMMY_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
if (!process.env.DATABASE_URL) {
  dotenv.config({ path: path.resolve(currentDir, '../../../.env') });
}

const workerEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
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
    DELIVERY_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(10_000),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
    RETRY_DELAYS_MS: z.string().optional(),
    RETRY_JITTER_RATIO: z.coerce.number().min(0).max(0.5).default(0.2),
    SWEEPER_INTERVAL_MS: z.coerce.number().int().min(1_000).max(300_000).default(15_000),
    STALE_LOCK_MS: z.coerce.number().int().min(5_000).max(600_000).default(60_000),
    SWEEPER_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(100),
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

export type WorkerConfig = z.infer<typeof workerEnvSchema>;

export function loadWorkerConfig(source: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = workerEnvSchema.safeParse(source);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid worker configuration:\n${formatted}`);
  }
  return parsed.data;
}
