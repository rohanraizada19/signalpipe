import { Prisma, type Event } from '@signalpipe/db';
import { computeRequestHash, ConflictError } from '@signalpipe/shared';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { DeliveryQueueProducer } from '../../queue.js';
import { EventService, type EventRepository } from './event.service.js';

const NOW = new Date('2026-12-25T12:00:00.000Z');
const silentLogger = pino({ level: 'silent' });

function makeEvent(overrides: Partial<Event> = {}): Event {
  return {
    id: 'evt-1',
    tenantId: 'tenant-1',
    type: 'order.created',
    payload: { orderId: 'ord_1', amount: 500 },
    idempotencyKey: 'key-1',
    requestHash: computeRequestHash('order.created', { orderId: 'ord_1', amount: 500 }),
    createdAt: NOW,
    ...overrides,
  };
}

function makeQueue(enqueueImpl?: (id: string) => Promise<void>): DeliveryQueueProducer {
  return {
    enqueue: vi.fn(enqueueImpl ?? (async () => {})),
    close: vi.fn(async () => {}),
  };
}

describe('EventService', () => {
  it('commits event and deliveries, enqueues jobs, and marks enqueuedAt', async () => {
    const repo: EventRepository = {
      findByIdempotencyKey: vi.fn(async () => null),
      createEventAndDeliveries: vi.fn(async () => ({
        event: makeEvent(),
        deliveryIds: ['del-1', 'del-2'],
      })),
      markDeliveriesEnqueued: vi.fn(async () => {}),
      findDetailByIdAndTenant: vi.fn(async () => null),
    };
    const queue = makeQueue();
    const service = new EventService(repo, queue, silentLogger, 8);

    const result = await service.ingestEvent('tenant-1', 'key-1', {
      type: 'order.created',
      payload: { orderId: 'ord_1', amount: 500 },
    });

    expect(result.replayed).toBe(false);
    expect(result.deliveriesCreated).toBe(2);
    expect(queue.enqueue).toHaveBeenCalledTimes(2);
    expect(repo.markDeliveriesEnqueued).toHaveBeenCalledWith(['del-1', 'del-2'], expect.any(Date));
  });

  it('returns the existing event on duplicate Idempotency-Key with matching payload', async () => {
    const existing = makeEvent();
    const repo: EventRepository = {
      findByIdempotencyKey: vi.fn(async () => existing),
      createEventAndDeliveries: vi.fn(),
      markDeliveriesEnqueued: vi.fn(),
      findDetailByIdAndTenant: vi.fn(),
    };
    const queue = makeQueue();
    const service = new EventService(repo, queue, silentLogger, 8);

    const result = await service.ingestEvent('tenant-1', 'key-1', {
      type: 'order.created',
      // Reversed property order should still match canonical hash!
      payload: { amount: 500, orderId: 'ord_1' },
    });

    expect(result.replayed).toBe(true);
    expect(result.event.id).toBe('evt-1');
    expect(result.deliveriesCreated).toBe(0);
    expect(repo.createEventAndDeliveries).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('throws 409 Conflict when Idempotency-Key is reused with a different payload', async () => {
    const repo: EventRepository = {
      findByIdempotencyKey: vi.fn(async () => makeEvent()),
      createEventAndDeliveries: vi.fn(),
      markDeliveriesEnqueued: vi.fn(),
      findDetailByIdAndTenant: vi.fn(),
    };
    const service = new EventService(repo, makeQueue(), silentLogger, 8);

    await expect(
      service.ingestEvent('tenant-1', 'key-1', {
        type: 'order.created',
        payload: { orderId: 'ord_1', amount: 999 },
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('handles concurrent P2002 race condition by returning the winning event', async () => {
    const winner = makeEvent();
    const p2002 = new Prisma.PrismaClientKnownRequestError('Unique violation', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });

    const repo: EventRepository = {
      findByIdempotencyKey: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(winner),
      createEventAndDeliveries: vi.fn().mockRejectedValueOnce(p2002),
      markDeliveriesEnqueued: vi.fn(),
      findDetailByIdAndTenant: vi.fn(),
    };
    const service = new EventService(repo, makeQueue(), silentLogger, 8);

    const result = await service.ingestEvent('tenant-1', 'key-1', {
      type: 'order.created',
      payload: { orderId: 'ord_1', amount: 500 },
    });

    expect(result.replayed).toBe(true);
    expect(result.event.id).toBe('evt-1');
  });

  it('succeeds even if Redis enqueue fails (outbox leaves enqueuedAt null for sweeper)', async () => {
    const repo: EventRepository = {
      findByIdempotencyKey: vi.fn(async () => null),
      createEventAndDeliveries: vi.fn(async () => ({
        event: makeEvent(),
        deliveryIds: ['del-1'],
      })),
      markDeliveriesEnqueued: vi.fn(async () => {}),
      findDetailByIdAndTenant: vi.fn(),
    };
    const failingQueue = makeQueue(async () => {
      throw new Error('Redis connection refused');
    });
    const service = new EventService(repo, failingQueue, silentLogger, 8);

    const result = await service.ingestEvent('tenant-1', 'key-1', {
      type: 'order.created',
      payload: { orderId: 'ord_1', amount: 500 },
    });

    expect(result.replayed).toBe(false);
    expect(result.deliveriesCreated).toBe(1);
    expect(repo.markDeliveriesEnqueued).not.toHaveBeenCalled();
  });
});
