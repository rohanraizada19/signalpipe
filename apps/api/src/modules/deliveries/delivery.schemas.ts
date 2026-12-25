import { z } from 'zod';

export const deliveryIdParamSchema = z.object({
  id: z.string().uuid('Delivery ID must be a valid UUID'),
});

export const listDeliveriesQuerySchema = z.object({
  status: z.enum(['pending', 'delivering', 'succeeded', 'failed', 'dead']).optional(),
  endpointId: z.string().uuid().optional(),
  eventId: z.string().uuid().optional(),
  cursor: z.string().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type ListDeliveriesQuery = z.infer<typeof listDeliveriesQuerySchema>;
