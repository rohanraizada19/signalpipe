import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const DELIVERY_QUEUE_NAME = 'webhook-deliveries';

export interface DeliveryJobPayload {
  deliveryId: string;
}

/**
 * Abstraction over the background queue so domain services stay testable
 * without requiring a live Redis instance in unit tests.
 */
export interface DeliveryQueueProducer {
  enqueue(deliveryId: string, jobId?: string): Promise<void>;
  close(): Promise<void>;
}

export class BullMQDeliveryProducer implements DeliveryQueueProducer {
  private readonly redis: Redis;
  private readonly queue: Queue<DeliveryJobPayload>;

  constructor(redisUrl: string) {
    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
    });
    this.queue = new Queue<DeliveryJobPayload>(DELIVERY_QUEUE_NAME, {
      connection: this.redis,
      defaultJobOptions: {
        // Delivery retries are tracked in PostgreSQL (source of truth), not blindly by BullMQ.
        attempts: 1,
        removeOnComplete: 1000,
        removeOnFail: 1000,
      },
    });
  }

  async enqueue(deliveryId: string, jobId?: string): Promise<void> {
    await this.queue.add(
      'deliver',
      { deliveryId },
      {
        // Unique jobId prevents duplicate queued jobs for the same attempt while allowing replays.
        jobId: jobId ?? deliveryId,
      },
    );
  }

  async ping(): Promise<void> {
    const response = await this.redis.ping();
    if (response !== 'PONG') {
      throw new Error(`Unexpected Redis ping response: ${response}`);
    }
  }

  async close(): Promise<void> {
    await this.queue.close();
    await this.redis.quit();
  }
}
