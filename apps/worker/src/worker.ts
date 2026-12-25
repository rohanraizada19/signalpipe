import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { prisma } from '@signalpipe/db';
import { loadWorkerConfig } from './config.js';
import { DeliveryProcessor } from './delivery.processor.js';
import { PrismaDeliveryRepository } from './delivery.repository.js';
import { FetchWebhookSender } from './http-sender.js';
import { createWorkerLogger } from './logger.js';

const DELIVERY_QUEUE_NAME = 'webhook-deliveries';

interface DeliveryJobPayload {
  deliveryId: string;
}

async function main(): Promise<void> {
  const config = loadWorkerConfig();
  const logger = createWorkerLogger(config.LOG_LEVEL, config.NODE_ENV);
  const redis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  const processor = new DeliveryProcessor(
    new PrismaDeliveryRepository(prisma),
    new FetchWebhookSender({
      timeoutMs: config.DELIVERY_TIMEOUT_MS,
      allowLocalWebhooks: config.ALLOW_LOCAL_WEBHOOKS,
    }),
    logger,
    { encryptionKeyHex: config.WEBHOOK_SECRET_ENCRYPTION_KEY },
  );

  const worker = new Worker<DeliveryJobPayload>(
    DELIVERY_QUEUE_NAME,
    async (job: Job<DeliveryJobPayload>) => {
      await processor.process(job.data.deliveryId);
    },
    {
      connection: redis,
      concurrency: config.WORKER_CONCURRENCY,
    },
  );

  worker.on('failed', (job, err) => {
    logger.error({ err, jobId: job?.id, deliveryId: job?.data?.deliveryId }, 'Worker job crashed');
  });

  worker.on('error', (err) => {
    logger.error({ err }, 'Worker runtime error');
  });

  logger.info(
    {
      queue: DELIVERY_QUEUE_NAME,
      concurrency: config.WORKER_CONCURRENCY,
      allowLocalWebhooks: config.ALLOW_LOCAL_WEBHOOKS,
      timeoutMs: config.DELIVERY_TIMEOUT_MS,
    },
    'SignalPipe Worker started',
  );

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Graceful worker shutdown started');
    try {
      // Waits for in-flight HTTP deliveries to finish before closing DB & Redis.
      await worker.close();
      await redis.quit();
      await prisma.$disconnect();
      logger.info('Graceful worker shutdown completed');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'Error during worker shutdown');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

main().catch((err: unknown) => {
  console.error('Failed to start SignalPipe Worker:', err);
  process.exit(1);
});
