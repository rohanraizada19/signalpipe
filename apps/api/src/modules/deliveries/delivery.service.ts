import type { DeliveryStatus, Prisma, PrismaClient } from '@signalpipe/db';
import { ConflictError, NotFoundError, ValidationError } from '@signalpipe/shared';
import type { Logger } from 'pino';
import type { DeliveryQueueProducer } from '../../queue.js';
import type { ListDeliveriesQuery } from './delivery.schemas.js';

export interface DeliveryListItem {
  id: string;
  eventId: string;
  eventType: string;
  endpointId: string;
  endpointUrl: string;
  status: DeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  lastStatusCode: number | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DeliveryCursor {
  createdAt: string;
  id: string;
}

export interface DeliveryReplayRecord {
  id: string;
  status: DeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  endpointStatus: string;
}

export interface DeliveryQueryRepository {
  listByTenant(
    tenantId: string,
    filters: {
      status?: DeliveryStatus;
      endpointId?: string;
      eventId?: string;
      cursor?: DeliveryCursor;
      limit: number;
    },
  ): Promise<DeliveryListItem[]>;
  findForReplay(tenantId: string, deliveryId: string): Promise<DeliveryReplayRecord | null>;
  resetForReplay(
    deliveryId: string,
    data: { nextAttemptAt: Date; maxAttempts: number },
  ): Promise<DeliveryListItem>;
  markEnqueued(deliveryId: string, enqueuedAt: Date): Promise<void>;
}

export function encodeDeliveryCursor(cursor: DeliveryCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeDeliveryCursor(raw: string): DeliveryCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'createdAt' in parsed &&
      'id' in parsed &&
      typeof parsed.createdAt === 'string' &&
      typeof parsed.id === 'string' &&
      !Number.isNaN(Date.parse(parsed.createdAt))
    ) {
      return { createdAt: parsed.createdAt, id: parsed.id };
    }
  } catch {
    // Fall through to ValidationError below.
  }
  throw new ValidationError('Invalid pagination cursor');
}

export class PrismaDeliveryQueryRepository implements DeliveryQueryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async listByTenant(
    tenantId: string,
    filters: Parameters<DeliveryQueryRepository['listByTenant']>[1],
  ): Promise<DeliveryListItem[]> {
    const where: Prisma.DeliveryWhereInput = {
      event: { tenantId },
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.endpointId ? { endpointId: filters.endpointId } : {}),
      ...(filters.eventId ? { eventId: filters.eventId } : {}),
      ...(filters.cursor
        ? {
            OR: [
              { createdAt: { lt: new Date(filters.cursor.createdAt) } },
              {
                createdAt: new Date(filters.cursor.createdAt),
                id: { lt: filters.cursor.id },
              },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.delivery.findMany({
      where,
      take: filters.limit + 1,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        event: { select: { type: true } },
        endpoint: { select: { url: true } },
      },
    });

    return rows.map((row) => ({
      id: row.id,
      eventId: row.eventId,
      eventType: row.event.type,
      endpointId: row.endpointId,
      endpointUrl: row.endpoint.url,
      status: row.status,
      attemptCount: row.attemptCount,
      maxAttempts: row.maxAttempts,
      nextAttemptAt: row.nextAttemptAt,
      lastStatusCode: row.lastStatusCode,
      lastError: row.lastError,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }));
  }

  async findForReplay(tenantId: string, deliveryId: string): Promise<DeliveryReplayRecord | null> {
    const row = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, event: { tenantId } },
      select: {
        id: true,
        status: true,
        attemptCount: true,
        maxAttempts: true,
        endpoint: { select: { status: true } },
      },
    });
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      status: row.status,
      attemptCount: row.attemptCount,
      maxAttempts: row.maxAttempts,
      endpointStatus: row.endpoint.status,
    };
  }

  async resetForReplay(
    deliveryId: string,
    data: { nextAttemptAt: Date; maxAttempts: number },
  ): Promise<DeliveryListItem> {
    const row = await this.prisma.delivery.update({
      where: { id: deliveryId },
      data: {
        status: 'pending',
        nextAttemptAt: data.nextAttemptAt,
        enqueuedAt: null,
        lockedAt: null,
        maxAttempts: data.maxAttempts,
        lastError: null,
      },
      include: {
        event: { select: { type: true } },
        endpoint: { select: { url: true } },
      },
    });

    return {
      id: row.id,
      eventId: row.eventId,
      eventType: row.event.type,
      endpointId: row.endpointId,
      endpointUrl: row.endpoint.url,
      status: row.status,
      attemptCount: row.attemptCount,
      maxAttempts: row.maxAttempts,
      nextAttemptAt: row.nextAttemptAt,
      lastStatusCode: row.lastStatusCode,
      lastError: row.lastError,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async markEnqueued(deliveryId: string, enqueuedAt: Date): Promise<void> {
    await this.prisma.delivery.update({
      where: { id: deliveryId },
      data: { enqueuedAt },
    });
  }
}

export class DeliveryQueryService {
  private readonly now: () => Date;

  constructor(
    private readonly repo: DeliveryQueryRepository,
    private readonly queue: DeliveryQueueProducer,
    private readonly logger: Logger,
    now?: () => Date,
  ) {
    this.now = now ?? (() => new Date());
  }

  async listDeliveries(
    tenantId: string,
    query: ListDeliveriesQuery,
  ): Promise<{ items: DeliveryListItem[]; nextCursor: string | null }> {
    const cursor = query.cursor ? decodeDeliveryCursor(query.cursor) : undefined;
    const rows = await this.repo.listByTenant(tenantId, {
      status: query.status,
      endpointId: query.endpointId,
      eventId: query.eventId,
      cursor,
      limit: query.limit,
    });

    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    const lastItem = items[items.length - 1];
    const nextCursor =
      hasMore && lastItem
        ? encodeDeliveryCursor({ createdAt: lastItem.createdAt.toISOString(), id: lastItem.id })
        : null;

    return { items, nextCursor };
  }

  /**
   * Re-queues a `dead` or `failed` delivery for an immediate fresh attempt.
   * Grants +1 extra attempt if `attemptCount >= maxAttempts` so replayed dead-letter
   * items execute instead of immediately going dead again.
   */
  async replayDelivery(tenantId: string, deliveryId: string): Promise<DeliveryListItem> {
    const record = await this.repo.findForReplay(tenantId, deliveryId);
    if (!record) {
      throw new NotFoundError('Delivery', deliveryId);
    }

    if (record.status !== 'dead' && record.status !== 'failed') {
      throw new ConflictError(
        `Only 'dead' or 'failed' deliveries can be replayed (current status: '${record.status}')`,
      );
    }

    const now = this.now();
    const nextMaxAttempts =
      record.attemptCount >= record.maxAttempts ? record.attemptCount + 1 : record.maxAttempts;

    const updated = await this.repo.resetForReplay(deliveryId, {
      nextAttemptAt: now,
      maxAttempts: nextMaxAttempts,
    });

    const jobId = `${deliveryId}-replay-${now.getTime()}`;
    try {
      await this.queue.enqueue(deliveryId, jobId);
      await this.repo.markEnqueued(deliveryId, now);
    } catch (err) {
      this.logger.warn(
        { err, deliveryId },
        'Failed to enqueue replayed delivery immediately; sweeper will recover it',
      );
    }

    return updated;
  }
}
