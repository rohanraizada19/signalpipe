import type { PrismaClient } from '@signalpipe/db';
import type { Logger } from 'pino';
import type { DeliveryScheduler } from './queue.js';

export interface SweptDelivery {
  id: string;
  attemptCount: number;
  reason: 'outbox_un_enqueued' | 'retry_due' | 'stale_lock';
}

export interface SweeperRepository {
  claimDueRecoveries(batchSize: number, staleBefore: Date, now: Date): Promise<SweptDelivery[]>;
  clearEnqueuedFlag(deliveryId: string): Promise<void>;
}

/**
 * Uses PostgreSQL `FOR UPDATE SKIP LOCKED` so multiple worker instances can run
 * the sweeper simultaneously with zero duplicate recoveries or lock contention.
 */
export class PrismaSweeperRepository implements SweeperRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async claimDueRecoveries(
    batchSize: number,
    staleBefore: Date,
    now: Date,
  ): Promise<SweptDelivery[]> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{ id: string; status: string; attempt_count: number; enqueued_at: Date | null }>
      >`
        SELECT id, status, attempt_count, enqueued_at
        FROM deliveries
        WHERE
          (status = 'pending' AND enqueued_at IS NULL AND next_attempt_at <= ${now})
          OR (status = 'failed' AND next_attempt_at <= ${now})
          OR (status = 'delivering' AND locked_at < ${staleBefore})
        ORDER BY next_attempt_at ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      `;

      if (rows.length === 0) {
        return [];
      }

      const ids = rows.map((row) => row.id);
      await tx.delivery.updateMany({
        where: { id: { in: ids } },
        data: {
          status: 'pending',
          lockedAt: null,
          enqueuedAt: now,
          nextAttemptAt: now,
        },
      });

      return rows.map((row) => ({
        id: row.id,
        attemptCount: row.attempt_count,
        reason:
          row.status === 'delivering'
            ? 'stale_lock'
            : row.status === 'failed'
              ? 'retry_due'
              : 'outbox_un_enqueued',
      }));
    });
  }

  async clearEnqueuedFlag(deliveryId: string): Promise<void> {
    await this.prisma.delivery.update({
      where: { id: deliveryId },
      data: { enqueuedAt: null },
    });
  }
}

export interface DeliverySweeperOptions {
  intervalMs: number;
  staleLockMs: number;
  batchSize: number;
  now?: () => Date;
}

/**
 * Periodically scans PostgreSQL for:
 *  1. Outbox deliveries committed before an API crash (`enqueued_at IS NULL`)
 *  2. Failed deliveries whose retry time has arrived (`next_attempt_at <= NOW()`)
 *  3. Deliveries stuck in `delivering` after a worker crashed (`locked_at < staleBefore`)
 */
export class DeliverySweeper {
  private readonly now: () => Date;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly repo: SweeperRepository,
    private readonly scheduler: DeliveryScheduler,
    private readonly logger: Logger,
    private readonly options: DeliverySweeperOptions,
  ) {
    this.now = options.now ?? (() => new Date());
  }

  start(): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      void this.runOnce();
    }, this.options.intervalMs);
    this.timer.unref();
    void this.runOnce();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runOnce(): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;

    try {
      const now = this.now();
      const staleBefore = new Date(now.getTime() - this.options.staleLockMs);
      const recovered = await this.repo.claimDueRecoveries(
        this.options.batchSize,
        staleBefore,
        now,
      );

      if (recovered.length === 0) {
        return 0;
      }

      for (const item of recovered) {
        const jobId = `${item.id}-sweep-${item.attemptCount}-${now.getTime()}`;
        try {
          await this.scheduler.schedule(item.id, 0, jobId);
        } catch (err) {
          // Clear enqueuedAt so the next sweeper cycle picks it up again once Redis recovers.
          await this.repo.clearEnqueuedFlag(item.id).catch(() => {});
          this.logger.warn(
            { err, deliveryId: item.id, reason: item.reason },
            'Sweeper failed to re-enqueue delivery; will retry next cycle',
          );
        }
      }

      this.logger.info(
        { count: recovered.length, reasons: recovered.map((item) => item.reason) },
        'Sweeper recovered deliveries',
      );
      return recovered.length;
    } catch (err) {
      this.logger.error({ err }, 'Sweeper cycle failed');
      return 0;
    } finally {
      this.running = false;
    }
  }
}
