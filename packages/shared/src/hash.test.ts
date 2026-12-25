import { describe, expect, it } from 'vitest';
import { canonicalizeJson, computeRequestHash } from './hash.js';

describe('canonical request hashing', () => {
  it('produces identical hashes regardless of object key order', () => {
    const hashA = computeRequestHash('order.created', {
      amount: 500,
      id: 'ord_1',
      meta: { b: 2, a: 1 },
    });
    const hashB = computeRequestHash('order.created', {
      meta: { a: 1, b: 2 },
      id: 'ord_1',
      amount: 500,
    });

    expect(hashA).toHaveLength(64);
    expect(hashA).toBe(hashB);
  });

  it('produces different hashes when payload or event type changes', () => {
    const base = computeRequestHash('order.created', { amount: 500 });
    const diffAmount = computeRequestHash('order.created', { amount: 501 });
    const diffType = computeRequestHash('order.paid', { amount: 500 });

    expect(base).not.toBe(diffAmount);
    expect(base).not.toBe(diffType);
  });

  it('preserves array order and ignores undefined object fields', () => {
    expect(canonicalizeJson([1, 2, 3])).not.toBe(canonicalizeJson([3, 2, 1]));
    expect(canonicalizeJson({ a: 1, b: undefined })).toBe(canonicalizeJson({ a: 1 }));
  });
});
