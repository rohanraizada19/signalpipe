import { Router } from 'express';
import { UnauthorizedError, ValidationError } from '@signalpipe/shared';
import { asyncHandler } from '../../middleware/async-handler.js';
import { validateRequest } from '../../middleware/validate.js';
import { eventIdParamSchema, idempotencyKeySchema, ingestEventSchema } from './event.schemas.js';
import type { EventService } from './event.service.js';

export function createEventsRouter(eventService: EventService): Router {
  const router = Router();

  router.post(
    '/',
    validateRequest('body', ingestEventSchema),
    asyncHandler(async (req, res) => {
      if (!req.tenant) {
        throw new UnauthorizedError();
      }

      const keyCheck = idempotencyKeySchema.safeParse(req.header('idempotency-key'));
      if (!keyCheck.success) {
        throw new ValidationError(
          keyCheck.error.issues[0]?.message ?? 'Invalid Idempotency-Key header',
        );
      }

      const result = await eventService.ingestEvent(req.tenant.id, keyCheck.data, req.body);
      res.status(result.replayed ? 200 : 202).json({ data: result });
    }),
  );

  router.get(
    '/:id',
    validateRequest('params', eventIdParamSchema),
    asyncHandler(async (req, res) => {
      if (!req.tenant) {
        throw new UnauthorizedError();
      }
      const event = await eventService.getEventDetail(req.tenant.id, req.params.id as string);
      res.status(200).json({ data: event });
    }),
  );

  return router;
}
