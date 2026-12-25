import { describe, expect, it } from 'vitest';
import {
  computeRetryDelayMs,
  decideNextAttempt,
  DEFAULT_RETRY_DELAYS_MS,
  parseRetryDelaysMs,
} from './retry.js';

describe('retry schedule helpers', () => {
  it('parses custom comma-separated retry delays and defaults safely', () => {
    expect(parseRetryDelaysMs(undefined)).toEqual([...DEFAULT_RETRY_DELAYS_MS]);
    expect(parseRetryDelaysMs('1000, 2000, 5000')).toEqual([1000, 2000, 5000]);
    expect(() => parseRetryDelaysMs('abc, -5')).toThrow(/RETRY_DELAYS_MS/);
  });

  it('applies symmetric jitter deterministically within +/-20% bounds', () => {
    const low = computeRetryDelayMs(1, [10_000, 30_000], 0.2, () => 0);
    const mid = computeRetryDelayMs(1, [10_000, 30_000], 0.2, () => 0.5);
    const high = computeRetryDelayMs(1, [10_000, 30_000], 0.2, () => 1);

    expect(low).toBe(8_000);
    expect(mid).toBe(10_000);
    expect(high).toBe(12_000);
  });

  it('clamps to the last configured interval when attempt exceeds schedule length', () => {
    const delay = computeRetryDelayMs(10, [1_000, 5_000], 0, () => 0.5);
    expect(delay).toBe(5_000);
  });

  it('schedules a retry before maxAttempts and marks dead at maxAttempts', () => {
    const now = new Date('2026-12-26T00:00:00.000Z');
    const retry = decideNextAttempt({
      attemptNumber: 1,
      maxAttempts: 8,
      delaysMs: [10_000, 30_000],
      jitterRatio: 0,
      now,
    });
    expect(retry.status).toBe('failed');
    expect(retry.delayMs).toBe(10_000);
    expect(retry.nextAttemptAt?.toISOString()).toBe('2026-12-26T00:00:10.000Z');

    const dead = decideNextAttempt({
      attemptNumber: 8,
      maxAttempts: 8,
      delaysMs: [10_000, 30_000],
      jitterRatio: 0,
      now,
    });
    expect(dead).toEqual({ status: 'dead', delayMs: null, nextAttemptAt: null });
  });
});
