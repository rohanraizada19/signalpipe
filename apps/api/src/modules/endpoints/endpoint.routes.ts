import { Router } from 'express';
import { UnauthorizedError } from '@signalpipe/shared';
import { asyncHandler } from '../../middleware/async-handler.js';
import { validateRequest } from '../../middleware/validate.js';
import {
  createEndpointSchema,
  endpointIdParamSchema,
  updateEndpointSchema,
} from './endpoint.schemas.js';
import type { EndpointService } from './endpoint.service.js';

export function createEndpointsRouter(endpointService: EndpointService): Router {
  const router = Router();

  router.post(
    '/',
    validateRequest('body', createEndpointSchema),
    asyncHandler(async (req, res) => {
      if (!req.tenant) {
        throw new UnauthorizedError();
      }
      const created = await endpointService.createEndpoint(req.tenant.id, req.body);
      res.status(201).json({ data: created });
    }),
  );

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      if (!req.tenant) {
        throw new UnauthorizedError();
      }
      const endpoints = await endpointService.listEndpoints(req.tenant.id);
      res.status(200).json({ data: endpoints });
    }),
  );

  router.get(
    '/:id',
    validateRequest('params', endpointIdParamSchema),
    asyncHandler(async (req, res) => {
      if (!req.tenant) {
        throw new UnauthorizedError();
      }
      const endpoint = await endpointService.getEndpoint(req.tenant.id, req.params.id as string);
      res.status(200).json({ data: endpoint });
    }),
  );

  router.patch(
    '/:id',
    validateRequest('params', endpointIdParamSchema),
    validateRequest('body', updateEndpointSchema),
    asyncHandler(async (req, res) => {
      if (!req.tenant) {
        throw new UnauthorizedError();
      }
      const updated = await endpointService.updateEndpoint(
        req.tenant.id,
        req.params.id as string,
        req.body,
      );
      res.status(200).json({ data: updated });
    }),
  );

  router.post(
    '/:id/rotate-secret',
    validateRequest('params', endpointIdParamSchema),
    asyncHandler(async (req, res) => {
      if (!req.tenant) {
        throw new UnauthorizedError();
      }
      const rotated = await endpointService.rotateSecret(req.tenant.id, req.params.id as string);
      res.status(200).json({ data: rotated });
    }),
  );

  router.delete(
    '/:id',
    validateRequest('params', endpointIdParamSchema),
    asyncHandler(async (req, res) => {
      if (!req.tenant) {
        throw new UnauthorizedError();
      }
      await endpointService.deleteEndpoint(req.tenant.id, req.params.id as string);
      res.status(204).send();
    }),
  );

  return router;
}
