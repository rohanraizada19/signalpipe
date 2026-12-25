import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

export const DELIVERY_QUEUE_NAME = 'webhook-deliveries';

export interface DeliveryJobPayload {
  deliveryId: string;
}

export interface DeliveryScheduler {
  schedule(deliveryId: string, delayMs: number, jobId: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * Enqueues immediate or delayed webhook delivery jobs into BullMQ.
 * Unique per-attempt jobIds prevent BullMQ from silently deduplicating retries
 * or crash-recovery re-enqueues against a previously completed jobId.
 */
export class BullMQDeliveryScheduler implements DeliveryScheduler {
  private readonly queue: Queue<DeliveryJobPayload>;

  constructor(redis: Redis) {
    this.queue = new Queue<DeliveryJobPayload>(DELIVERY_QUEUE_NAME, {
      connection: redis,
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: 1000,
        removeOnFail: 1000,
      },
    });
  }

  async schedule(deliveryId: string, delayMs: number, jobId: string): Promise<void> {
    await this.queue.add(
      'deliver',
      { deliveryId },
      {
        jobId,
        ...(delayMs > 0 ? { delay: delayMs } : {}),
      },
    );
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}
