import { ConflictError, NotFoundError, ValidationError } from '@signalpipe/shared';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { DeliveryQueueProducer } from '../../queue.js';
import {
  decodeDeliveryCursor,
  DeliveryQueryService,
  encodeDeliveryCursor,
  type DeliveryListItem,
  type DeliveryQueryRepository,
} from './delivery.service.js';

const NOW = new Date('2026-12-26T00:00:00.000Z');
const silentLogger = pino({ level: 'silent' });

function makeItem(id: string, status: DeliveryListItem['status'] = 'dead'): DeliveryListItem {
  return {
    id,
    eventId: 'evt-1',
    eventType: 'order.created',
    endpointId: 'ep-1',
    endpointUrl: 'http://localhost:5001/webhook',
    status,
    attemptCount: 8,
    maxAttempts: 8,
    nextAttemptAt: NOW,
    lastStatusCode: 500,
    lastError: 'HTTP 500',
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeQueue(): DeliveryQueueProducer {
  return {
    enqueue: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
}

describe('DeliveryQueryService', () => {
  it('encodes and decodes opaque cursor pagination safely', () => {
    const encoded = encodeDeliveryCursor({ createdAt: NOW.toISOString(), id: 'del-1' });
    expect(decodeDeliveryCursor(encoded)).toEqual({ createdAt: NOW.toISOString(), id: 'del-1' });
    expect(() => decodeDeliveryCursor('not-valid-base64')).toThrow(ValidationError);
  });

  it('returns nextCursor when more rows exist beyond limit', async () => {
    const repo: DeliveryQueryRepository = {
      listByTenant: vi.fn(async () => [makeItem('del-1'), makeItem('del-2'), makeItem('del-3')]),
      findForReplay: vi.fn(),
      resetForReplay: vi.fn(),
      markEnqueued: vi.fn(),
    };
    const service = new DeliveryQueryService(repo, makeQueue(), silentLogger, () => NOW);

    const result = await service.listDeliveries('tenant-1', { limit: 2, status: 'dead' });
    expect(result.items).toHaveLength(2);
    expect(result.nextCursor).not.toBeNull();
    expect(decodeDeliveryCursor(result.nextCursor!).id).toBe('del-2');
  });

  it('replays a dead delivery, bumps maxAttempts by 1, and enqueues with a unique jobId', async () => {
    const repo: DeliveryQueryRepository = {
      listByTenant: vi.fn(),
      findForReplay: vi.fn(async () => ({
        id: 'del-dead',
        status: 'dead',
        attemptCount: 8,
        maxAttempts: 8,
        endpointStatus: 'active',
      })),
      resetForReplay: vi.fn(async () => makeItem('del-dead', 'pending')),
      markEnqueued: vi.fn(async () => {}),
    };
    const queue = makeQueue();
    const service = new DeliveryQueryService(repo, queue, silentLogger, () => NOW);

    const replayed = await service.replayDelivery('tenant-1', 'del-dead');
    expect(replayed.status).toBe('pending');
    expect(repo.resetForReplay).toHaveBeenCalledWith('del-dead', {
      nextAttemptAt: NOW,
      maxAttempts: 9,
    });
    expect(queue.enqueue).toHaveBeenCalledWith('del-dead', `del-dead-replay-${NOW.getTime()}`);
    expect(repo.markEnqueued).toHaveBeenCalledWith('del-dead', NOW);
  });

  it('rejects replaying succeeded or missing deliveries', async () => {
    const repo: DeliveryQueryRepository = {
      listByTenant: vi.fn(),
      findForReplay: vi
        .fn()
        .mockResolvedValueOnce({
          id: 'del-ok',
          status: 'succeeded',
          attemptCount: 1,
          maxAttempts: 8,
          endpointStatus: 'active',
        })
        .mockResolvedValueOnce(null),
      resetForReplay: vi.fn(),
      markEnqueued: vi.fn(),
    };
    const service = new DeliveryQueryService(repo, makeQueue(), silentLogger, () => NOW);

    await expect(service.replayDelivery('tenant-1', 'del-ok')).rejects.toBeInstanceOf(
      ConflictError,
    );
    await expect(service.replayDelivery('tenant-1', 'del-missing')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
