import { Prisma, type Event, type PrismaClient } from '@signalpipe/db';
import { computeRequestHash, ConflictError, NotFoundError } from '@signalpipe/shared';
import type { Logger } from 'pino';
import type { DeliveryQueueProducer } from '../../queue.js';
import type { IngestEventInput } from './event.schemas.js';

export interface OutboxIngestResult {
  event: Event;
  deliveryIds: string[];
}

export interface EventWithDeliveries {
  id: string;
  type: string;
  payload: unknown;
  idempotencyKey: string;
  createdAt: Date;
  deliveries: Array<{
    id: string;
    endpointId: string;
    status: string;
    attemptCount: number;
    maxAttempts: number;
    nextAttemptAt: Date;
    lastStatusCode: number | null;
    lastError: string | null;
    createdAt: Date;
    attempts: Array<{
      id: string;
      attemptNumber: number;
      attemptedAt: Date;
      statusCode: number | null;
      responseMs: number | null;
      error: string | null;
      responseSnippet: string | null;
    }>;
  }>;
}

export interface EventRepository {
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<Event | null>;
  createEventAndDeliveries(input: {
    tenantId: string;
    type: string;
    payload: Prisma.InputJsonValue;
    idempotencyKey: string;
    requestHash: string;
    maxAttempts: number;
  }): Promise<OutboxIngestResult>;
  markDeliveriesEnqueued(deliveryIds: string[], enqueuedAt: Date): Promise<void>;
  findDetailByIdAndTenant(eventId: string, tenantId: string): Promise<EventWithDeliveries | null>;
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

export class PrismaEventRepository implements EventRepository {
  constructor(private readonly prisma: PrismaClient) {}

  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<Event | null> {
    return this.prisma.event.findUnique({
      where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
    });
  }

  /**
   * Transactional Outbox: persists the event AND one pending delivery row per matching active
   * endpoint inside a single atomic database transaction before touching Redis.
   */
  async createEventAndDeliveries(input: {
    tenantId: string;
    type: string;
    payload: Prisma.InputJsonValue;
    idempotencyKey: string;
    requestHash: string;
    maxAttempts: number;
  }): Promise<OutboxIngestResult> {
    return this.prisma.$transaction(async (tx) => {
      const event = await tx.event.create({
        data: {
          tenantId: input.tenantId,
          type: input.type,
          payload: input.payload,
          idempotencyKey: input.idempotencyKey,
          requestHash: input.requestHash,
        },
      });

      const subscribedEndpoints = await tx.endpoint.findMany({
        where: {
          tenantId: input.tenantId,
          status: 'active',
          OR: [{ eventTypes: { has: input.type } }, { eventTypes: { has: '*' } }],
        },
        select: { id: true },
      });

      if (subscribedEndpoints.length === 0) {
        return { event, deliveryIds: [] };
      }

      const deliveries = await tx.delivery.createManyAndReturn({
        data: subscribedEndpoints.map((endpoint) => ({
          eventId: event.id,
          endpointId: endpoint.id,
          status: 'pending' as const,
          maxAttempts: input.maxAttempts,
          enqueuedAt: null,
        })),
        select: { id: true },
      });

      return { event, deliveryIds: deliveries.map((d) => d.id) };
    });
  }

  async markDeliveriesEnqueued(deliveryIds: string[], enqueuedAt: Date): Promise<void> {
    if (deliveryIds.length === 0) {
      return;
    }
    await this.prisma.delivery.updateMany({
      where: { id: { in: deliveryIds } },
      data: { enqueuedAt },
    });
  }

  findDetailByIdAndTenant(eventId: string, tenantId: string): Promise<EventWithDeliveries | null> {
    return this.prisma.event.findFirst({
      where: { id: eventId, tenantId },
      select: {
        id: true,
        type: true,
        payload: true,
        idempotencyKey: true,
        createdAt: true,
        deliveries: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            endpointId: true,
            status: true,
            attemptCount: true,
            maxAttempts: true,
            nextAttemptAt: true,
            lastStatusCode: true,
            lastError: true,
            createdAt: true,
            attempts: {
              orderBy: { attemptNumber: 'asc' },
              select: {
                id: true,
                attemptNumber: true,
                attemptedAt: true,
                statusCode: true,
                responseMs: true,
                error: true,
                responseSnippet: true,
              },
            },
          },
        },
      },
    });
  }
}

export interface IngestResult {
  event: {
    id: string;
    type: string;
    idempotencyKey: string;
    createdAt: Date;
  };
  deliveriesCreated: number;
  replayed: boolean;
}

export class EventService {
  constructor(
    private readonly repo: EventRepository,
    private readonly queue: DeliveryQueueProducer,
    private readonly logger: Logger,
    private readonly maxAttempts: number,
  ) {}

  async ingestEvent(
    tenantId: string,
    idempotencyKey: string,
    input: IngestEventInput,
  ): Promise<IngestResult> {
    const requestHash = computeRequestHash(input.type, input.payload);

    // Fast path for sequential retries with the same Idempotency-Key.
    const existing = await this.repo.findByIdempotencyKey(tenantId, idempotencyKey);
    if (existing) {
      return this.resolveExistingEvent(existing, requestHash);
    }

    let created: OutboxIngestResult;
    try {
      created = await this.repo.createEventAndDeliveries({
        tenantId,
        type: input.type,
        payload: input.payload as Prisma.InputJsonValue,
        idempotencyKey,
        requestHash,
        maxAttempts: this.maxAttempts,
      });
    } catch (err) {
      // Handle concurrent duplicate requests racing past the initial lookup.
      if (!isUniqueViolation(err)) {
        throw err;
      }
      const winner = await this.repo.findByIdempotencyKey(tenantId, idempotencyKey);
      if (!winner) {
        throw err;
      }
      return this.resolveExistingEvent(winner, requestHash);
    }

    await this.enqueueBestEffort(created.deliveryIds);

    return {
      event: {
        id: created.event.id,
        type: created.event.type,
        idempotencyKey: created.event.idempotencyKey,
        createdAt: created.event.createdAt,
      },
      deliveriesCreated: created.deliveryIds.length,
      replayed: false,
    };
  }

  async getEventDetail(tenantId: string, eventId: string): Promise<EventWithDeliveries> {
    const event = await this.repo.findDetailByIdAndTenant(eventId, tenantId);
    if (!event) {
      throw new NotFoundError('Event', eventId);
    }
    return event;
  }

  private resolveExistingEvent(existing: Event, requestHash: string): IngestResult {
    if (existing.requestHash !== requestHash) {
      throw new ConflictError(
        'Idempotency-Key was already used with a different event type or payload',
        'IDEMPOTENCY_MISMATCH',
      );
    }
    return {
      event: {
        id: existing.id,
        type: existing.type,
        idempotencyKey: existing.idempotencyKey,
        createdAt: existing.createdAt,
      },
      deliveriesCreated: 0,
      replayed: true,
    };
  }

  /**
   * Because the event & delivery rows are already durably committed in PostgreSQL,
   * a Redis failure here must NOT fail the API request — the M4 sweeper will pick up
   * any delivery rows where `enqueued_at IS NULL`.
   */
  private async enqueueBestEffort(deliveryIds: string[]): Promise<void> {
    if (deliveryIds.length === 0) {
      return;
    }

    const enqueuedIds: string[] = [];
    for (const deliveryId of deliveryIds) {
      try {
        await this.queue.enqueue(deliveryId);
        enqueuedIds.push(deliveryId);
      } catch (err) {
        this.logger.warn(
          { err, deliveryId },
          'Failed to enqueue delivery immediately; sweeper will recover it',
        );
      }
    }

    if (enqueuedIds.length > 0) {
      try {
        await this.repo.markDeliveriesEnqueued(enqueuedIds, new Date());
      } catch (err) {
        this.logger.warn({ err, count: enqueuedIds.length }, 'Failed to stamp enqueuedAt');
      }
    }
  }
}
