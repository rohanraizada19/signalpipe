import { Router } from 'express';
import type { PrismaClient } from '@signalpipe/db';
import type { Logger } from 'pino';
import { asyncHandler } from '../../middleware/async-handler.js';

export function createHealthRouter(
  prisma: PrismaClient,
  checkRedis: () => Promise<void>,
  logger: Logger,
): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok', service: 'signalpipe-api' });
  });

  router.get(
    '/ready',
    asyncHandler(async (_req, res) => {
      const checks: Record<string, 'ok' | 'error'> = { database: 'ok', redis: 'ok' };

      try {
        await prisma.$queryRaw`SELECT 1`;
      } catch (err) {
        checks.database = 'error';
        logger.warn({ err }, 'Readiness check failed for database');
      }

      try {
        await checkRedis();
      } catch (err) {
        checks.redis = 'error';
        logger.warn({ err }, 'Readiness check failed for redis');
      }

      const healthy = checks.database === 'ok' && checks.redis === 'ok';
      res.status(healthy ? 200 : 503).json({
        status: healthy ? 'ready' : 'degraded',
        checks,
      });
    }),
  );

  return router;
}
