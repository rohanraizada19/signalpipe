import { prisma } from '@signalpipe/db';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { BullMQDeliveryProducer } from './queue.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL, config.NODE_ENV);
  const queue = new BullMQDeliveryProducer(config.REDIS_URL);

  const app = createApp({
    config,
    prisma,
    queue,
    checkRedis: () => queue.ping(),
    logger,
  });

  const server = app.listen(config.API_PORT, () => {
    logger.info({ port: config.API_PORT }, 'SignalPipe API listening');
  });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Graceful shutdown started');
    server.close(async () => {
      try {
        await queue.close();
        await prisma.$disconnect();
        logger.info('Graceful shutdown completed');
        process.exit(0);
      } catch (err) {
        logger.error({ err }, 'Error during graceful shutdown');
        process.exit(1);
      }
    });

    // Hard safety exit if open connections prevent clean shutdown.
    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

main().catch((err: unknown) => {
  console.error('Failed to start SignalPipe API:', err);
  process.exit(1);
});
