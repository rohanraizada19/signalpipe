import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { prisma } from '@signalpipe/db';
import { parseRetryDelaysMs } from '@signalpipe/shared';
import { loadWorkerConfig } from './config.js';
import { DeliveryProcessor } from './delivery.processor.js';
import { PrismaDeliveryRepository } from './delivery.repository.js';
import { FetchWebhookSender } from './http-sender.js';
import { createWorkerLogger } from './logger.js';
import { BullMQDeliveryScheduler, DELIVERY_QUEUE_NAME, type DeliveryJobPayload } from './queue.js';
import { DeliverySweeper, PrismaSweeperRepository } from './sweeper.js';

async function main(): Promise<void> {
  const config = loadWorkerConfig();
  const logger = createWorkerLogger(config.LOG_LEVEL, config.NODE_ENV);
  const retryDelaysMs = parseRetryDelaysMs(config.RETRY_DELAYS_MS);

  const workerRedis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });
  const queueRedis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  const scheduler = new BullMQDeliveryScheduler(queueRedis);
  const processor = new DeliveryProcessor(
    new PrismaDeliveryRepository(prisma),
    new FetchWebhookSender({
      timeoutMs: config.DELIVERY_TIMEOUT_MS,
      allowLocalWebhooks: config.ALLOW_LOCAL_WEBHOOKS,
    }),
    logger,
    {
      encryptionKeyHex: config.WEBHOOK_SECRET_ENCRYPTION_KEY,
      retryDelaysMs,
      retryJitterRatio: config.RETRY_JITTER_RATIO,
    },
    scheduler,
  );

  const sweeper = new DeliverySweeper(new PrismaSweeperRepository(prisma), scheduler, logger, {
    intervalMs: config.SWEEPER_INTERVAL_MS,
    staleLockMs: config.STALE_LOCK_MS,
    batchSize: config.SWEEPER_BATCH_SIZE,
  });

  const worker = new Worker<DeliveryJobPayload>(
    DELIVERY_QUEUE_NAME,
    async (job: Job<DeliveryJobPayload>) => {
      await processor.process(job.data.deliveryId);
    },
    {
      connection: workerRedis,
      concurrency: config.WORKER_CONCURRENCY,
    },
  );

  worker.on('failed', (job, err) => {
    logger.error({ err, jobId: job?.id, deliveryId: job?.data?.deliveryId }, 'Worker job crashed');
  });

  worker.on('error', (err) => {
    logger.error({ err }, 'Worker runtime error');
  });

  sweeper.start();

  logger.info(
    {
      queue: DELIVERY_QUEUE_NAME,
      concurrency: config.WORKER_CONCURRENCY,
      allowLocalWebhooks: config.ALLOW_LOCAL_WEBHOOKS,
      timeoutMs: config.DELIVERY_TIMEOUT_MS,
      retryDelaysMs,
      sweeperIntervalMs: config.SWEEPER_INTERVAL_MS,
      staleLockMs: config.STALE_LOCK_MS,
    },
    'SignalPipe Worker + Sweeper started',
  );

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Graceful worker shutdown started');
    try {
      sweeper.stop();
      await worker.close();
      await scheduler.close();
      await workerRedis.quit();
      await queueRedis.quit();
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
