import { z } from 'zod';

const EVENT_TYPE_REGEX = /^(\*|[a-z0-9]+([._-][a-z0-9]+)*)$/;

const webhookUrlSchema = z
  .string()
  .trim()
  .url('Must be a valid URL')
  .max(2048)
  .refine((raw) => {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  }, 'URL must use http or https protocol');

const eventTypesSchema = z
  .array(
    z
      .string()
      .trim()
      .regex(EVENT_TYPE_REGEX, 'Use lowercase event names like "order.created" or "*"'),
  )
  .min(1, 'Subscribe to at least one event type')
  .max(50);

export const endpointIdParamSchema = z.object({
  id: z.string().uuid('Endpoint ID must be a valid UUID'),
});

export const createEndpointSchema = z.object({
  url: webhookUrlSchema,
  description: z.string().trim().max(255).optional(),
  eventTypes: eventTypesSchema.default(['*']),
  rateLimitPerSec: z.number().int().min(1).max(1000).default(20),
  maxConcurrency: z.number().int().min(1).max(100).default(5),
});

export const updateEndpointSchema = z
  .object({
    url: webhookUrlSchema.optional(),
    description: z.string().trim().max(255).nullable().optional(),
    eventTypes: eventTypesSchema.optional(),
    status: z.enum(['active', 'paused', 'disabled']).optional(),
    rateLimitPerSec: z.number().int().min(1).max(1000).optional(),
    maxConcurrency: z.number().int().min(1).max(100).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update',
  });

export type CreateEndpointInput = z.infer<typeof createEndpointSchema>;
export type UpdateEndpointInput = z.infer<typeof updateEndpointSchema>;
