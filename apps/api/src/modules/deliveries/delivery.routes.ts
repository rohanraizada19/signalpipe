import { Router } from 'express';
import { UnauthorizedError } from '@signalpipe/shared';
import { asyncHandler } from '../../middleware/async-handler.js';
import { validateRequest } from '../../middleware/validate.js';
import { deliveryIdParamSchema, listDeliveriesQuerySchema } from './delivery.schemas.js';
import type { DeliveryQueryService } from './delivery.service.js';

export function createDeliveriesRouter(deliveryService: DeliveryQueryService): Router {
  const router = Router();

  router.get(
    '/',
    validateRequest('query', listDeliveriesQuerySchema),
    asyncHandler(async (req, res) => {
      if (!req.tenant) {
        throw new UnauthorizedError();
      }
      const result = await deliveryService.listDeliveries(
        req.tenant.id,
        req.query as unknown as Parameters<DeliveryQueryService['listDeliveries']>[1],
      );
      res.status(200).json({
        data: result.items,
        pagination: { nextCursor: result.nextCursor },
      });
    }),
  );

  router.post(
    '/:id/replay',
    validateRequest('params', deliveryIdParamSchema),
    asyncHandler(async (req, res) => {
      if (!req.tenant) {
        throw new UnauthorizedError();
      }
      const replayed = await deliveryService.replayDelivery(req.tenant.id, req.params.id as string);
      res.status(202).json({ data: replayed });
    }),
  );

  return router;
}
