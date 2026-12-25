import { z } from 'zod';

const EVENT_TYPE_REGEX = /^[a-z0-9]+([._-][a-z0-9]+)*$/;

export const eventIdParamSchema = z.object({
  id: z.string().uuid('Event ID must be a valid UUID'),
});

export const ingestEventSchema = z.object({
  type: z
    .string()
    .trim()
    .regex(EVENT_TYPE_REGEX, 'Event type must be lowercase dot/underscore/hyphen separated')
    .max(128),
  payload: z.record(z.unknown(), {
    required_error: 'payload must be a JSON object',
  }),
});

export const idempotencyKeySchema = z
  .string({ required_error: 'Idempotency-Key header is required' })
  .trim()
  .min(1, 'Idempotency-Key cannot be empty')
  .max(255, 'Idempotency-Key must be 255 characters or fewer');

export type IngestEventInput = z.infer<typeof ingestEventSchema>;
