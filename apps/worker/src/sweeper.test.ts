import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { DeliveryScheduler } from './queue.js';
import { DeliverySweeper, type SweeperRepository } from './sweeper.js';

const NOW = new Date('2026-12-26T01:00:00.000Z');
const silentLogger = pino({ level: 'silent' });

describe('DeliverySweeper', () => {
  it('re-enqueues un-enqueued outbox rows, due retries, and stale locks immediately', async () => {
    const repo: SweeperRepository = {
      claimDueRecoveries: vi.fn(async () => [
        { id: 'del-outbox', attemptCount: 0, reason: 'outbox_un_enqueued' },
        { id: 'del-retry', attemptCount: 2, reason: 'retry_due' },
        { id: 'del-stale', attemptCount: 1, reason: 'stale_lock' },
      ]),
      clearEnqueuedFlag: vi.fn(async () => {}),
    };
    const scheduler: DeliveryScheduler = {
      schedule: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };

    const sweeper = new DeliverySweeper(repo, scheduler, silentLogger, {
      intervalMs: 15_000,
      staleLockMs: 60_000,
      batchSize: 50,
      now: () => NOW,
    });

    const count = await sweeper.runOnce();
    expect(count).toBe(3);
    expect(repo.claimDueRecoveries).toHaveBeenCalledWith(50, new Date(NOW.getTime() - 60_000), NOW);
    expect(scheduler.schedule).toHaveBeenCalledTimes(3);
    expect(scheduler.schedule).toHaveBeenCalledWith(
      'del-stale',
      0,
      `del-stale-sweep-1-${NOW.getTime()}`,
    );
  });

  it('does nothing when no recoveries are due', async () => {
    const repo: SweeperRepository = {
      claimDueRecoveries: vi.fn(async () => []),
      clearEnqueuedFlag: vi.fn(async () => {}),
    };
    const scheduler: DeliveryScheduler = {
      schedule: vi.fn(),
      close: vi.fn(),
    };
    const sweeper = new DeliverySweeper(repo, scheduler, silentLogger, {
      intervalMs: 15_000,
      staleLockMs: 60_000,
      batchSize: 50,
      now: () => NOW,
    });

    expect(await sweeper.runOnce()).toBe(0);
    expect(scheduler.schedule).not.toHaveBeenCalled();
  });
});
