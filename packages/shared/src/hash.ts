import { createHash } from 'node:crypto';

/**
 * Recursively converts any JSON-compatible value into a deterministic string representation
 * by sorting object keys. Ensures semantically identical JSON bodies produce the same hash
 * regardless of property insertion order.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }

  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const entries = sortedKeys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`);
  return `{${entries.join(',')}}`;
}

/**
 * Computes a deterministic SHA-256 hash of an incoming event's type and payload.
 * Used to reject reused Idempotency-Key values with mismatched request bodies (409 Conflict).
 */
export function computeRequestHash(type: string, payload: unknown): string {
  const canonical = canonicalizeJson({ type, payload });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
