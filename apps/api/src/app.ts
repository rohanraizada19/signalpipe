import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { PrismaClient } from '@signalpipe/db';
import type { Logger } from 'pino';
import type { AppConfig } from './config.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler.js';
import { createRequestContextMiddleware } from './middleware/request-context.js';
import { createDeliveriesRouter } from './modules/deliveries/delivery.routes.js';
import {
  DeliveryQueryService,
  PrismaDeliveryQueryRepository,
} from './modules/deliveries/delivery.service.js';
import { createEndpointsRouter } from './modules/endpoints/endpoint.routes.js';
import { EndpointService, PrismaEndpointRepository } from './modules/endpoints/endpoint.service.js';
import { createEventsRouter } from './modules/events/event.routes.js';
import { EventService, PrismaEventRepository } from './modules/events/event.service.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import type { DeliveryQueueProducer } from './queue.js';

export interface AppDependencies {
  config: AppConfig;
  prisma: PrismaClient;
  queue: DeliveryQueueProducer;
  checkRedis: () => Promise<void>;
  logger: Logger;
}

export function createApp(deps: AppDependencies): Express {
  const { config, prisma, queue, checkRedis, logger } = deps;
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGIN }));
  app.use(express.json({ limit: '1mb' }));
  app.use(...createRequestContextMiddleware(logger));

  // Public health & readiness probes (no API key required).
  app.use(createHealthRouter(prisma, checkRedis, logger));

  const requireAuth = createAuthMiddleware(prisma);

  const endpointService = new EndpointService(new PrismaEndpointRepository(prisma), {
    encryptionKeyHex: config.WEBHOOK_SECRET_ENCRYPTION_KEY,
    rotationGraceHours: config.SECRET_ROTATION_GRACE_HOURS,
  });

  const eventService = new EventService(
    new PrismaEventRepository(prisma),
    queue,
    logger,
    config.MAX_DELIVERY_ATTEMPTS,
  );

  const deliveryService = new DeliveryQueryService(
    new PrismaDeliveryQueryRepository(prisma),
    queue,
    logger,
  );

  app.use('/v1/endpoints', requireAuth, createEndpointsRouter(endpointService));
  app.use('/v1/events', requireAuth, createEventsRouter(eventService));
  app.use('/v1/deliveries', requireAuth, createDeliveriesRouter(deliveryService));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger, config.NODE_ENV === 'production'));

  return app;
}
