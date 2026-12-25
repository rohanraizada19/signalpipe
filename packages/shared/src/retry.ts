export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [
  10_000, // 10 seconds
  30_000, // 30 seconds
  120_000, // 2 minutes
  600_000, // 10 minutes
  3_600_000, // 1 hour
  10_800_000, // 3 hours
  21_600_000, // 6 hours
];

export const DEFAULT_RETRY_JITTER_RATIO = 0.2;
const MIN_RETRY_DELAY_MS = 100;

/**
 * Parses a comma-separated list of retry delays in milliseconds from environment config.
 * Falls back to DEFAULT_RETRY_DELAYS_MS when unset.
 */
export function parseRetryDelaysMs(raw?: string): number[] {
  if (!raw || raw.trim().length === 0) {
    return [...DEFAULT_RETRY_DELAYS_MS];
  }

  const values = raw
    .split(',')
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((value) => Number.isFinite(value) && value > 0);

  if (values.length === 0) {
    throw new Error('RETRY_DELAYS_MS must contain at least one positive integer (ms)');
  }
  return values;
}

/**
 * Computes the exponential backoff delay with symmetric random jitter.
 * Jitter spreads retry storms over time so a recovering receiver is not hammered
 * simultaneously by thousands of synchronized retries ("thundering herd").
 */
export function computeRetryDelayMs(
  failedAttemptNumber: number,
  delaysMs: readonly number[] = DEFAULT_RETRY_DELAYS_MS,
  jitterRatio = DEFAULT_RETRY_JITTER_RATIO,
  randomFn: () => number = Math.random,
): number {
  if (delaysMs.length === 0) {
    throw new Error('Retry delays schedule cannot be empty');
  }
  const index = Math.min(Math.max(failedAttemptNumber - 1, 0), delaysMs.length - 1);
  const baseDelay = delaysMs[index] ?? DEFAULT_RETRY_DELAYS_MS[0]!;
  // randomFn() in [0, 1) -> factor in [-jitterRatio, +jitterRatio]
  const jitterFactor = (randomFn() * 2 - 1) * jitterRatio;
  const jittered = Math.round(baseDelay * (1 + jitterFactor));
  return Math.max(MIN_RETRY_DELAY_MS, jittered);
}

export interface RetryDecisionInput {
  attemptNumber: number;
  maxAttempts: number;
  delaysMs: readonly number[];
  jitterRatio: number;
  now: Date;
  randomFn?: () => number;
}

export type RetryDecision =
  | { status: 'dead'; delayMs: null; nextAttemptAt: null }
  | { status: 'failed'; delayMs: number; nextAttemptAt: Date };

/**
 * Decides whether a failed delivery should be retried (with jittered backoff) or
 * moved permanently to the dead-letter state (`dead`).
 */
export function decideNextAttempt(input: RetryDecisionInput): RetryDecision {
  if (input.attemptNumber >= input.maxAttempts) {
    return { status: 'dead', delayMs: null, nextAttemptAt: null };
  }

  const delayMs = computeRetryDelayMs(
    input.attemptNumber,
    input.delaysMs,
    input.jitterRatio,
    input.randomFn,
  );
  return {
    status: 'failed',
    delayMs,
    nextAttemptAt: new Date(input.now.getTime() + delayMs),
  };
}
